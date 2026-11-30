import type { Prisma } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';

/**
 * Solid Ten Sign (A2-30): the most fields one envelope (document or template) may hold.
 *
 * The direct link checks in the database (migrations 20261123120000 to 20261124150000) run once
 * per removed signature field and take one advisory lock shared by every template. Their cost
 * grows with the square of the number of fields a save removes: 2000 removed fields held the lock
 * about 200 ms, 6000 about 1.6 s, and every other team's template save waited that long. With
 * this cap the worst save holds it well under 100 ms.
 *
 * Real use is far below: a long contract has a few hundred fields at most (ten per page on a
 * 100-page file is 1000).
 */
export const MAX_FIELDS_PER_ENVELOPE = 1000;

export const FIELD_LIMIT_MESSAGE = `A document or template can have at most ${MAX_FIELDS_PER_ENVELOPE} fields. Remove some fields and try again.`;

/** True when an envelope may hold `total` fields after the change. */
export const isWithinFieldLimit = (total: number) => total <= MAX_FIELDS_PER_ENVELOPE;

/** Throws a plain 400 when the envelope would hold more fields than the limit. */
export const assertFieldCountWithinLimit = (total: number) => {
  if (!isWithinFieldLimit(total)) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: FIELD_LIMIT_MESSAGE,
      userMessage: FIELD_LIMIT_MESSAGE,
      statusCode: 400,
    });
  }
};

export const FIELD_REMOVAL_LIMIT_MESSAGE = `One save can remove at most ${MAX_FIELDS_PER_ENVELOPE} fields. Remove fewer fields, save, and repeat.`;

/**
 * Solid Ten Sign (A2-30 review): the rule for a save that replaces the whole field list
 * (`setFieldsForDocument`, `setFieldsForTemplate`).
 * - The new list may not go above the cap. An envelope that already holds more (made before the
 *   cap) may keep its count or go down, but not up.
 * - One save may remove at most MAX_FIELDS_PER_ENVELOPE fields. The direct link checks cost grows
 *   with the square of the removed count, so this bounds the time one save holds the lock even
 *   on an oversized envelope. Such an envelope is cut down in steps.
 */
export const assertFieldSaveWithinLimit = ({
  existingCount,
  nextCount,
  removedCount,
}: {
  existingCount: number;
  nextCount: number;
  removedCount: number;
}) => {
  if (nextCount > Math.max(MAX_FIELDS_PER_ENVELOPE, existingCount)) {
    assertFieldCountWithinLimit(nextCount);
  }

  if (removedCount > MAX_FIELDS_PER_ENVELOPE) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: FIELD_REMOVAL_LIMIT_MESSAGE,
      userMessage: FIELD_REMOVAL_LIMIT_MESSAGE,
      statusCode: 400,
    });
  }
};

/**
 * Solid Ten Sign (A2-30 review): locks the envelope row (FOR UPDATE) so parallel adds to one
 * envelope run one after another. Call it as the FIRST statement of the transaction that adds
 * fields: a row lock taken after an insert that references the envelope would be an upgrade
 * from the insert's key-share lock, and two such transactions could deadlock.
 */
export const lockEnvelopeForFieldCount = async (tx: Prisma.TransactionClient, envelopeId: string) => {
  await tx.$queryRaw`SELECT "id" FROM "Envelope" WHERE "id" = ${envelopeId} FOR UPDATE`;
};

/**
 * Solid Ten Sign (A2-30 review): counts the envelope's fields inside the transaction (after the
 * envelope lock, so the count includes every committed parallel add) and refuses when `adding`
 * more would go above the cap.
 */
export const assertFieldCountInTransaction = async (
  tx: Prisma.TransactionClient,
  envelopeId: string,
  adding: number,
) => {
  if (adding <= 0) {
    return;
  }

  const existing = await tx.field.count({ where: { envelopeId } });

  assertFieldCountWithinLimit(existing + adding);
};

/** The number of fields that the PDF placeholders of these items make (one field per placeholder). */
export const countPlaceholderFields = (items: ReadonlyArray<{ placeholders?: readonly unknown[] | null }>) =>
  items.reduce((total, item) => total + (item.placeholders?.length ?? 0), 0);
