import type { Field, Recipient } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { canRecipientBeModified, canRecipientFieldsBeModified } from '../../utils/recipients';

/**
 * Solid Ten Sign (audit 2, A2-12): the bulk field save (setFieldsForDocument) judged an existing
 * field by the recipient named in the request, and deleted left-out fields with no check at all.
 * A sender could then move, resize or delete the signed field of a signer who already signed
 * (the Signature row goes with it).
 *
 * This rule judges every existing field by its OWN stored recipient. When that recipient can no
 * longer be modified (signed, or has filled in a field), the field must be in the request,
 * unchanged, and still for the same recipient.
 *
 * Solid Ten Sign (audit 2, A2-12 review): a NEW field (no stored field with its id) may only name
 * a recipient whose fields can still be modified. The save runs this rule again under the
 * envelope lock, so a signer who completes between the editor's read and the lock cannot get a
 * new (unfilled, maybe required) field that would block the seal.
 */
export const SIGNED_FIELD_LOCKED_MESSAGE =
  'A recipient has already signed or filled in this field, so it cannot be moved, changed or removed. Reload the page.';

type ExistingField = Field;

type RequestedField = { id?: number | null; recipientId: number };

export type BulkFieldSaveViolation = {
  fieldId: number | null;
  reason: 'REMOVED' | 'CHANGED' | 'RECIPIENT_CHANGED' | 'NEW_FIELD_FOR_LOCKED_RECIPIENT';
};

export const findBulkFieldSaveViolation = <T extends RequestedField>({
  existingFields,
  recipients,
  requestedFields,
  hasFieldBeenChanged,
}: {
  existingFields: ExistingField[];
  recipients: Recipient[];
  requestedFields: T[];
  hasFieldBeenChanged: (existing: ExistingField, requested: T) => boolean;
}): BulkFieldSaveViolation | null => {
  for (const existing of existingFields) {
    const owner = recipients.find((recipient) => recipient.id === existing.recipientId);

    const isOwnerLocked = !owner || !canRecipientBeModified(owner, existingFields);

    if (!isOwnerLocked) {
      continue;
    }

    const requested = requestedFields.find((field) => field.id === existing.id);

    if (!requested) {
      return { fieldId: existing.id, reason: 'REMOVED' };
    }

    if (requested.recipientId !== existing.recipientId) {
      return { fieldId: existing.id, reason: 'RECIPIENT_CHANGED' };
    }

    if (hasFieldBeenChanged(existing, requested)) {
      return { fieldId: existing.id, reason: 'CHANGED' };
    }
  }

  for (const requested of requestedFields) {
    if (existingFields.some((existing) => existing.id === requested.id)) {
      continue;
    }

    const recipient = recipients.find((candidate) => candidate.id === requested.recipientId);

    if (!recipient || !canRecipientFieldsBeModified(recipient, existingFields)) {
      return { fieldId: requested.id ?? null, reason: 'NEW_FIELD_FOR_LOCKED_RECIPIENT' };
    }
  }

  return null;
};

export const assertBulkFieldSaveAllowed = <T extends RequestedField>(
  options: Parameters<typeof findBulkFieldSaveViolation<T>>[0],
) => {
  const violation = findBulkFieldSaveViolation(options);

  if (violation) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: SIGNED_FIELD_LOCKED_MESSAGE,
      userMessage: SIGNED_FIELD_LOCKED_MESSAGE,
      statusCode: 400,
    });
  }
};
