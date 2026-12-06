import { DOCUMENT_AUDIT_LOG_TYPE } from '@documenso/lib/types/document-audit-logs';
import type { RequestMetadata } from '@documenso/lib/universal/extract-request-metadata';
import { createDocumentAuditLogData } from '@documenso/lib/utils/document-audit-logs';
import { prisma } from '@documenso/prisma';
import { EnvelopeType, ReadStatus } from '@prisma/client';

import type { TDocumentAccessAuthTypes } from '../../types/document-auth';
import { markRecipientOpened } from './mark-document-opened';
import { isOpenedBySignerEnabled } from './opened-by-signer-flag';

export type ViewedDocumentOptions = {
  token: string;
  recipientAccessAuth?: TDocumentAccessAuthTypes[];
  requestMetadata?: RequestMetadata;
  /**
   * Solid Ten Sign: in-person signing, where a staff member hands the device over, keeps marking
   * "opened" on load whatever NEXT_PRIVATE_ST_OPENED_BY_SIGNER says.
   */
  isPersonPresent?: boolean;
};

export const viewedDocument = async ({
  token,
  recipientAccessAuth,
  requestMetadata,
  isPersonPresent = false,
}: ViewedDocumentOptions) => {
  const recipient = await prisma.recipient.findFirst({
    where: {
      token,
      envelope: {
        type: EnvelopeType.DOCUMENT,
      },
    },
  });

  if (!recipient) {
    return;
  }

  // Solid Ten Sign: with the switch on, a load proves only that the link was requested (a mail
  // scanner requests it too); "opened" waits for a person (markDocumentOpenedWithToken).
  const isLinkRequestOnly = !isPersonPresent && isOpenedBySignerEnabled();

  await prisma.documentAuditLog.create({
    data: createDocumentAuditLogData({
      type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_VIEWED,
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
        ...(isLinkRequestOnly ? { linkRequestOnly: true } : {}),
      },
    }),
  });

  if (isLinkRequestOnly || recipient.readStatus === ReadStatus.OPENED) {
    return;
  }

  // Don't schedule reminders for manually distributed documents —
  // there's no email pathway to send them through.
  await markRecipientOpened({ recipient, recipientAccessAuth, requestMetadata });
};
