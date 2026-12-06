import { prisma } from '@documenso/prisma';
import type { Recipient } from '@prisma/client';
import { EnvelopeType, ReadStatus, SendStatus, WebhookTriggerEvents } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { DOCUMENT_AUDIT_LOG_TYPE } from '../../types/document-audit-logs';
import type { TDocumentAccessAuthTypes } from '../../types/document-auth';
import { mapEnvelopeToWebhookDocumentPayload, ZWebhookDocumentSchema } from '../../types/webhook-payload';
import type { RequestMetadata } from '../../universal/extract-request-metadata';
import { createDocumentAuditLogData } from '../../utils/document-audit-logs';
import { extractDocumentAuthMethods } from '../../utils/document-auth';
import { logger } from '../../utils/logger';
import { getOpenedRefusal, type OpenedRefusal } from '../../utils/opened-by-signer';
import { isRecipientExpired } from '../../utils/recipients';
import { getIsRecipientsTurnToSign } from '../recipient/get-is-recipient-turn';
import { triggerWebhook } from '../webhooks/trigger/trigger-webhook';
import { isRecipientAuthorized } from './is-recipient-authorized';
import { isOpenedBySignerEnabled } from './opened-by-signer-flag';

type MarkableRecipient = Pick<Recipient, 'id' | 'envelopeId' | 'name' | 'email' | 'role'>;

/**
 * Records that the recipient opened the document: `readStatus`, `sendStatus` and `sentAt` (a
 * manually distributed document has no send step, so opening it is what makes it "sent"), one
 * DOCUMENT_OPENED audit entry with this request's IP and user agent, and the webhook.
 *
 * The update is conditional on NOT_OPENED, so of two concurrent calls (two tabs, a reload storm)
 * exactly one writes the audit entry and fires the webhook.
 *
 * @returns Whether this call recorded it.
 */
export const markRecipientOpened = async ({
  recipient,
  recipientAccessAuth,
  requestMetadata,
}: {
  recipient: MarkableRecipient;
  recipientAccessAuth?: TDocumentAccessAuthTypes[];
  requestMetadata?: RequestMetadata;
}) => {
  const isMarked = await prisma.$transaction(async (tx) => {
    const { count } = await tx.recipient.updateMany({
      where: { id: recipient.id, readStatus: ReadStatus.NOT_OPENED },
      data: { sendStatus: SendStatus.SENT, readStatus: ReadStatus.OPENED },
    });

    if (count === 0) {
      return false;
    }

    // The email may have been sent before they opened it.
    await tx.recipient.updateMany({
      where: { id: recipient.id, sentAt: null },
      data: { sentAt: new Date() },
    });

    await tx.documentAuditLog.create({
      data: createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_OPENED,
        envelopeId: recipient.envelopeId,
        user: {
          name: recipient.name,
          email: recipient.email,
        },
        requestMetadata,
        data: {
          recipientEmail: recipient.email,
          recipientId: recipient.id,
          recipientName: recipient.name,
          recipientRole: recipient.role,
          accessAuth: recipientAccessAuth ?? [],
        },
      }),
    });

    return true;
  });

  if (!isMarked) {
    return false;
  }

  // "Opened" is committed; a webhook that cannot be queued must not fail the signer's request
  // (the safety net runs before sign, complete and reject).
  try {
    const envelope = await prisma.envelope.findUniqueOrThrow({
      where: {
        id: recipient.envelopeId,
      },
      include: {
        documentMeta: true,
        recipients: true,
      },
    });

    await triggerWebhook({
      event: WebhookTriggerEvents.DOCUMENT_OPENED,
      data: ZWebhookDocumentSchema.parse(mapEnvelopeToWebhookDocumentPayload(envelope)),
      userId: envelope.userId,
      teamId: envelope.teamId,
    });
  } catch (err) {
    logger.error({ msg: 'DOCUMENT_OPENED webhook could not be triggered', envelopeId: recipient.envelopeId, err });
  }

  return true;
};

export type MarkDocumentOpenedResult =
  | { status: 'OPENED' }
  | { status: 'ALREADY_OPENED' }
  | { status: 'NOT_ALLOWED'; refusal: Exclude<OpenedRefusal, 'ALREADY_OPENED'> };

/**
 * Records "opened" for the recipient of a signing link, on the signing page's rules: nothing is
 * recorded unless the page would show this caller the document (getOpenedRefusal).
 *
 * `userId` is the browser session's user, used only for an ACCOUNT access rule; pass undefined for
 * an API token or a sign-in locked for in-person signing, as the token access middleware does.
 */
export const markDocumentOpenedWithToken = async ({
  token,
  userId,
  requestMetadata,
  isSignerAction = false,
}: {
  token: string;
  userId?: number;
  requestMetadata?: RequestMetadata;
  /**
   * The safety net: field, file and decline calls do not check the signing turn, so "opened" is
   * recorded for them whatever the turn, or "signed" could come before "opened" in the log.
   */
  isSignerAction?: boolean;
}): Promise<MarkDocumentOpenedResult> => {
  const recipient = await prisma.recipient.findFirst({
    where: {
      token,
      envelope: {
        type: EnvelopeType.DOCUMENT,
      },
    },
    include: {
      envelope: {
        select: {
          status: true,
          deletedAt: true,
          authOptions: true,
          user: { select: { disabled: true } },
        },
      },
    },
  });

  if (!recipient) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Recipient not found',
    });
  }

  const { envelope } = recipient;

  const isAccessSatisfied = await isRecipientAuthorized({
    type: 'ACCESS',
    documentAuthOptions: envelope.authOptions,
    recipient,
    userId,
  });

  const refusal = getOpenedRefusal({
    readStatus: recipient.readStatus,
    signingStatus: recipient.signingStatus,
    envelopeStatus: envelope.status,
    isEnvelopeDeleted: envelope.deletedAt !== null,
    isSenderDisabled: envelope.user.disabled,
    isExpired: isRecipientExpired(recipient),
    isRecipientsTurn:
      isSignerAction || !isAccessSatisfied || recipient.readStatus === ReadStatus.OPENED
        ? true
        : await getIsRecipientsTurnToSign({ token }),
    isAccessSatisfied,
  });

  if (refusal === 'ALREADY_OPENED') {
    return { status: 'ALREADY_OPENED' };
  }

  if (refusal) {
    return { status: 'NOT_ALLOWED', refusal };
  }

  const { derivedRecipientAccessAuth } = extractDocumentAuthMethods({
    documentAuth: envelope.authOptions,
    recipientAuth: recipient.authOptions,
  });

  const isMarked = await markRecipientOpened({
    recipient,
    recipientAccessAuth: derivedRecipientAccessAuth,
    requestMetadata,
  });

  return isMarked ? { status: 'OPENED' } : { status: 'ALREADY_OPENED' };
};

/**
 * The safety net: before a signer changes the envelope with a link token, "opened" is recorded
 * with that request's metadata, so the audit log and the certificate show "opened" before
 * "signed" even when the page's own report was blocked or never sent.
 *
 * A token that matches no recipient is left to the procedure (it answers as for any unknown
 * link). A refusal (not this recipient's turn, access not met, ...) records nothing and lets the
 * procedure refuse in its own words.
 */
export const ensureOpenedBeforeSignerAction = async ({
  tokens,
  userId,
  requestMetadata,
}: {
  tokens: string[];
  userId?: number;
  requestMetadata?: RequestMetadata;
}) => {
  if (!isOpenedBySignerEnabled()) {
    return;
  }

  for (const token of tokens) {
    try {
      await markDocumentOpenedWithToken({ token, userId, requestMetadata, isSignerAction: true });
    } catch (err) {
      if (AppError.parseError(err).code !== AppErrorCode.NOT_FOUND) {
        throw err;
      }
    }
  }
};
