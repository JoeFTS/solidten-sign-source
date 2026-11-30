import type { Prisma } from '@prisma/client';
import { DocumentStatus, RecipientRole, SigningStatus } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { lockEnvelopeForRecipientChange, RECIPIENT_CHANGED_MESSAGE } from '../envelope/envelope-transition-lock';

/**
 * Solid Ten Sign (audit 2, A2-42): delete the recipients a bulk save removed, inside the locked
 * transaction that re-checked them. Only a recipient who has not signed goes (a CC row is SIGNED
 * by design and may go). When fewer rows match than were asked for, someone signed in between:
 * refuse, and the whole save rolls back.
 */
export const deleteRemovedRecipientsUnderLock = async (
  tx: Prisma.TransactionClient,
  { envelopeId, recipientIds }: { envelopeId: string; recipientIds: number[] },
) => {
  const { count } = await tx.recipient.deleteMany({
    where: {
      envelopeId,
      id: { in: recipientIds },
      OR: [{ role: RecipientRole.CC }, { signingStatus: { not: SigningStatus.SIGNED } }],
    },
  });

  if (count !== recipientIds.length) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: RECIPIENT_CHANGED_MESSAGE,
      userMessage: RECIPIENT_CHANGED_MESSAGE,
      statusCode: 409,
    });
  }
};

export const RECIPIENT_ADD_CLOSED_MESSAGE = 'This document is no longer open for new recipients. Reload the page.';

/**
 * Solid Ten Sign (audit 2, A2-20): the bulk save may add recipients. Under the envelope lock,
 * refuse an add once the document is no longer a draft or pending (the seal moved it on).
 */
export const assertRecipientAddAllowedForStatus = ({
  status,
  isAdding,
}: {
  status: DocumentStatus;
  isAdding: boolean;
}) => {
  if (isAdding && status !== DocumentStatus.DRAFT && status !== DocumentStatus.PENDING) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: RECIPIENT_ADD_CLOSED_MESSAGE,
      userMessage: RECIPIENT_ADD_CLOSED_MESSAGE,
      statusCode: 400,
    });
  }
};

/**
 * Solid Ten Sign (audit 2, A2-42 review): the admin recipient delete checked "not signed" on a
 * read made before its transaction and deleted with no envelope lock, so a signer who completed
 * in between was deleted. Call this first in the delete's transaction: it takes the envelope
 * lock (the one a signer's completion takes) and refuses (409) when the recipient's token or
 * signing status changed since the read; then (400) when the document is no longer a draft or
 * pending. Returns the status read under the lock.
 */
export const lockEnvelopeForAdminRecipientDelete = async (
  tx: Prisma.TransactionClient,
  {
    envelopeId,
    recipient,
  }: { envelopeId: string; recipient: { id: number; token: string; signingStatus: SigningStatus } },
) => {
  const status = await lockEnvelopeForRecipientChange(tx, envelopeId, [
    { id: recipient.id, token: recipient.token, signingStatus: recipient.signingStatus },
  ]);

  if (status !== DocumentStatus.DRAFT && status !== DocumentStatus.PENDING) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'This document is no longer open for changes. Reload the page.',
      userMessage: 'This document is no longer open for changes. Reload the page.',
      statusCode: 400,
    });
  }

  return status;
};
