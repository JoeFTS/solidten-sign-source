import type { Prisma } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { canRecipientFieldsBeModified } from '../../utils/recipients';
import { lockEnvelopeForRecipientChange } from '../envelope/envelope-transition-lock';

export const RECIPIENT_FIELDS_LOCKED_MESSAGE = 'Recipient has already interacted with the document.';

/**
 * Solid Ten Sign (audit 2, A2-23): a sender's per-field create, update or delete checked
 * "may this recipient's fields still change" on a read made before its transaction, and then
 * wrote by field id with no lock. A signer's field write that committed in between (it runs
 * under the envelope lock) was then deleted or moved.
 *
 * Call this first inside the write transaction. It takes the same envelope lock the signer's
 * field write takes (refusing a pending document that waits for its seal), re-reads each named
 * recipient and the envelope's fields under the lock, and refuses when one of them can no
 * longer have its fields changed (signed, filled in a field, or is a viewer or CC).
 */
export const lockEnvelopeForSenderFieldChange = async (
  tx: Prisma.TransactionClient,
  { envelopeId, recipientIds }: { envelopeId: string; recipientIds: number[] },
) => {
  await lockEnvelopeForRecipientChange(tx, envelopeId);

  const uniqueIds = [...new Set(recipientIds)];

  const [recipients, fields] = await Promise.all([
    tx.recipient.findMany({ where: { envelopeId, id: { in: uniqueIds } } }),
    tx.field.findMany({ where: { envelopeId }, select: { recipientId: true, inserted: true } }),
  ]);

  const isOpen =
    recipients.length === uniqueIds.length &&
    recipients.every((recipient) => canRecipientFieldsBeModified(recipient, fields));

  if (!isOpen) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: RECIPIENT_FIELDS_LOCKED_MESSAGE,
      userMessage: RECIPIENT_FIELDS_LOCKED_MESSAGE,
      statusCode: 400,
    });
  }
};
