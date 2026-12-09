import { createHmac } from 'node:crypto';

import { prisma } from '@documenso/prisma';
import { DocumentStatus } from '@prisma/client';

import { formatHostCookieName } from '../../constants/auth';
import { DOCUMENSO_ENCRYPTION_KEY } from '../../constants/crypto';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { DOCUMENT_AUDIT_LOG_TYPE } from '../../types/document-audit-logs';
import { env } from '../../utils/env';
import { canSendMailToRecipient } from '../../utils/recipient-mail';
import { readLinkOnly } from '../../utils/st-link-only';
import {
  getConfidentialAccessCookieName,
  getConfidentialLinkDays,
  getConfidentialLinkExpiry,
  isConfidentialAccessCookieValid,
  maskEmailAddress,
  readCookie,
} from './confidential-access-rules';

export const RECIPIENT_LINK_DELETED_MESSAGE =
  'This document is no longer available. Contact the sender if you need a copy.';
export const RECIPIENT_LINK_EXPIRED_MESSAGE = 'This link has expired. Ask the sender to send you a new copy.';
export const RECIPIENT_LINK_CODE_REQUIRED_MESSAGE =
  'This document is confidential. Enter the code we emailed you to open it.';

export type RecipientLinkState =
  | { state: 'UNKNOWN' }
  | { state: 'OPEN'; isConfidentialCopy: boolean }
  | { state: 'DELETED' }
  | { state: 'EXPIRED'; recipientId: number }
  | {
      state: 'CODE_REQUIRED';
      recipient: { id: number; name: string; email: string; envelopeId: string };
      envelopeTitle: string;
      teamId: number;
      senderUserId: number;
      maskedEmail: string;
      canEmailCode: boolean;
    };

/** `__Host-` on https: Secure, path /, and no subdomain can set it. */
export const getConfidentialAccessCookieNameForApp = (token: string) =>
  formatHostCookieName(getConfidentialAccessCookieName(token));

export const getConfidentialAccessKey = () => {
  if (!DOCUMENSO_ENCRYPTION_KEY) {
    throw new Error('Missing NEXT_PRIVATE_ENCRYPTION_KEY');
  }

  // A key of its own, so a value made here can never stand for one made elsewhere with the same secret.
  return createHmac('sha256', DOCUMENSO_ENCRYPTION_KEY).update('st-confidential-access|v1').digest('hex');
};

/**
 * When this recipient's link to the completed confidential document ends: N days after the latest
 * of completion, the latest signed-copy email to this recipient, and the latest time the option was
 * turned on (an old document made confidential keeps its links for N days from then).
 */
export const getConfidentialLinkExpiresAt = async ({
  envelopeId,
  recipientId,
  completedAt,
}: {
  envelopeId: string;
  recipientId: number;
  completedAt: Date | null;
}) => {
  const [lastCompletedEmail, lastTurnedOn] = await Promise.all([
    prisma.documentAuditLog.findFirst({
      where: {
        envelopeId,
        type: DOCUMENT_AUDIT_LOG_TYPE.EMAIL_SENT,
        AND: [
          { data: { path: ['emailType'], equals: 'DOCUMENT_COMPLETED' } },
          { data: { path: ['recipientId'], equals: recipientId } },
          // The owner's own copy is logged with the owner's user id in `recipientId`.
          { NOT: { data: { path: ['recipientRole'], equals: 'OWNER' } } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
    prisma.documentAuditLog.findFirst({
      where: {
        envelopeId,
        type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_OPTION_UPDATED,
        data: { path: ['isEnabled'], equals: true },
      },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
  ]);

  return getConfidentialLinkExpiry({
    completedAt,
    lastCompletedEmailAt: lastCompletedEmail?.createdAt ?? null,
    turnedOnAt: lastTurnedOn?.createdAt ?? null,
    days: getConfidentialLinkDays(env('NEXT_PRIVATE_ST_CONFIDENTIAL_LINK_DAYS')),
  });
};

/**
 * Solid Ten Sign: whether a recipient link may still show its document.
 *
 * - The owner deleted the document (any status): closed for every recipient link. This overrides
 *   upstream, where a recipient kept the completed copy after the owner's soft delete.
 * - A completed confidential document (`completedCopyLinkOnly`): closed N days after the latest
 *   signed-copy email to this recipient, and before that open only on a browser that entered the
 *   emailed code in the last 30 minutes. The owner, signed in, is never asked.
 *
 * An unknown token is UNKNOWN: callers keep answering it as they do today.
 */
export const getRecipientLinkState = async ({
  token,
  userId,
  cookieHeader,
}: {
  token: string;
  userId?: number;
  cookieHeader?: string | null;
}): Promise<RecipientLinkState> => {
  const recipient = await prisma.recipient.findFirst({
    where: { token },
    select: {
      id: true,
      name: true,
      email: true,
      unverifiedEmailAt: true,
      envelopeId: true,
      envelope: {
        select: {
          title: true,
          status: true,
          deletedAt: true,
          completedAt: true,
          userId: true,
          teamId: true,
          documentMeta: { select: { emailSettings: true } },
        },
      },
    },
  });

  if (!recipient) {
    return { state: 'UNKNOWN' };
  }

  const { envelope } = recipient;

  if (envelope.deletedAt) {
    return { state: 'DELETED' };
  }

  const isConfidentialCopy =
    envelope.status === DocumentStatus.COMPLETED && readLinkOnly(envelope.documentMeta?.emailSettings) === true;

  if (!isConfidentialCopy || (userId !== undefined && userId === envelope.userId)) {
    return { state: 'OPEN', isConfidentialCopy };
  }

  const expiresAt = await getConfidentialLinkExpiresAt({
    envelopeId: recipient.envelopeId,
    recipientId: recipient.id,
    completedAt: envelope.completedAt,
  });

  if (expiresAt && expiresAt.getTime() <= Date.now()) {
    return { state: 'EXPIRED', recipientId: recipient.id };
  }

  const cookieValue = readCookie(cookieHeader, getConfidentialAccessCookieNameForApp(token));

  if (isConfidentialAccessCookieValid({ key: getConfidentialAccessKey(), token, value: cookieValue })) {
    return { state: 'OPEN', isConfidentialCopy };
  }

  return {
    state: 'CODE_REQUIRED',
    recipient: { id: recipient.id, name: recipient.name, email: recipient.email, envelopeId: recipient.envelopeId },
    envelopeTitle: envelope.title,
    teamId: envelope.teamId,
    senderUserId: envelope.userId,
    maskedEmail: maskEmailAddress(recipient.email),
    canEmailCode: canSendMailToRecipient(recipient),
  };
};

/**
 * Throws when the link may not show its document (tRPC and other callers that answer with an
 * error). `isStatusOnly` lets a call that returns only the signing status through a confidential
 * gate (the completion page polls it); a deleted document still answers nothing.
 */
export const assertRecipientLinkOpen = async (options: {
  token: string;
  userId?: number;
  cookieHeader?: string | null;
  isStatusOnly?: boolean;
}) => {
  const { state } = await getRecipientLinkState(options);

  if (state === 'DELETED') {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: RECIPIENT_LINK_DELETED_MESSAGE,
      userMessage: RECIPIENT_LINK_DELETED_MESSAGE,
      statusCode: 404,
    });
  }

  if (options.isStatusOnly) {
    return;
  }

  if (state === 'EXPIRED') {
    throw new AppError(AppErrorCode.UNAUTHORIZED, {
      message: RECIPIENT_LINK_EXPIRED_MESSAGE,
      userMessage: RECIPIENT_LINK_EXPIRED_MESSAGE,
      statusCode: 403,
    });
  }

  if (state === 'CODE_REQUIRED') {
    throw new AppError(AppErrorCode.UNAUTHORIZED, {
      message: RECIPIENT_LINK_CODE_REQUIRED_MESSAGE,
      userMessage: RECIPIENT_LINK_CODE_REQUIRED_MESSAGE,
      statusCode: 403,
    });
  }
};

/** The share page of a certificate's QR code: never for a confidential or deleted document. */
export const isConfidentialEmailSettings = (emailSettings: unknown) => readLinkOnly(emailSettings) === true;
