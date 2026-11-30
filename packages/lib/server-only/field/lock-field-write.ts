import { plainRefusal } from '@documenso/lib/errors/plain-refusal';
import type { Prisma } from '@prisma/client';
import { SigningStatus } from '@prisma/client';
import { AppError, AppErrorCode } from '../../errors/app-error';
import type { RequestMetadata } from '../../universal/extract-request-metadata';
import { fieldsContainUnsignedRequiredVisibleField } from '../../utils/field-conditions';
import {
  assertEnvelopeOpenForRecipientAction,
  lockPendingEnvelope,
  RECIPIENT_ALREADY_ACTED_MESSAGE,
} from '../envelope/envelope-transition-lock';
import { applyFieldLogic } from '../field-logic/apply-field-logic';
import { isFieldWriteStillHeld } from './field-write-holder';

/**
 * Solid Ten Sign (AUD-C2): a field write by link token (insert or uninsert) runs under the
 * envelope transition lock, the same lock a completion, decline, cancel or delete takes.
 *
 * Under the lock it re-checks that the envelope is still pending and open, and that both the
 * acting recipient and the field's owner are still NOT_SIGNED. A field of a recipient who has
 * completed (or declined) can then never change, and a race between a field write and a
 * completion has one clean winner.
 */
export const lockEnvelopeForFieldWrite = async (
  tx: Prisma.TransactionClient,
  {
    envelopeId,
    recipientIds,
    token,
    fieldId,
  }: {
    envelopeId: string;
    /** [acting recipient id, field's recipient id as read before the lock]. */
    recipientIds: [number, number];
    /** Solid Ten Sign (audit 2, A2-10): the link token the request presented. */
    token: string;
    /** Solid Ten Sign (audit 2, A2-10): the field the request writes. */
    fieldId: number;
  },
) => {
  await lockPendingEnvelope(tx, envelopeId);

  await assertEnvelopeOpenForRecipientAction(tx, envelopeId, recipientIds[0]);

  const recipients = await tx.recipient.findMany({
    where: { envelopeId, id: { in: recipientIds } },
    select: { id: true, signingStatus: true, token: true },
  });

  // Solid Ten Sign (audit 2, A2-10): a handover between the unlocked read and this lock rotates
  // the token or moves the field; the old link must not write into the new person's slot.
  const lockedField = await tx.field.findFirst({
    where: { id: fieldId, envelopeId },
    select: { recipientId: true },
  });

  const isOpen =
    recipients.length === new Set(recipientIds).size &&
    recipients.every((recipient) => recipient.signingStatus === SigningStatus.NOT_SIGNED) &&
    isFieldWriteStillHeld({
      actor: recipients.find((recipient) => recipient.id === recipientIds[0]),
      presentedToken: token,
      field: lockedField,
      expectedFieldRecipientId: recipientIds[1],
    });

  if (!isOpen) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: RECIPIENT_ALREADY_ACTED_MESSAGE,
      userMessage: RECIPIENT_ALREADY_ACTED_MESSAGE,
      statusCode: 400,
    });
  }
};

/**
 * Solid Ten Sign (AUD-C2): inside the completion's locked transaction, apply the field rules
 * and run the required-field check again on the fields as they are now. The check before the
 * lock can pass on a read made before a concurrent uninsert committed.
 */
export const assertRecipientFieldsCompleteUnderLock = async (
  tx: Prisma.TransactionClient,
  {
    envelopeId,
    recipientId,
    user,
    requestMetadata,
  }: {
    envelopeId: string;
    recipientId: number;
    user: { name: string; email: string };
    requestMetadata?: RequestMetadata;
  },
) => {
  await applyFieldLogic({ tx, envelopeId, recipientId, user, requestMetadata });

  const fields = await tx.field.findMany({ where: { envelopeId, recipientId } });

  if (fieldsContainUnsignedRequiredVisibleField(fields)) {
    throw plainRefusal(
      AppErrorCode.RECIPIENT_HAS_UNSIGNED_FIELDS,
      'Fill in every required field before you finish.',
      { recipientId, envelopeId },
      { statusCode: 400 },
    );
  }
};
