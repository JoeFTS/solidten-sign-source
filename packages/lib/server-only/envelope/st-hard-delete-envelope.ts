import type { Prisma } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { buildHardDeleteRecord, pickDocumentDataToErase } from './st-hard-delete-rules';

export type HardDeleteEnvelopeOptions = {
  envelopeId: string;
  /** The person who deleted it. Only the user id is kept. */
  actorUserId?: number | null;
};

/**
 * Solid Ten Sign (A2-24, A2-25): a hard delete takes the document's stored rows with it.
 *
 * Before: deleting an Envelope removed its items, recipients and fields, but kept
 * - its stored PDF rows (DocumentData: the current file of each item and every earlier copy
 *   recorded in DetachedDocumentData), because the cascade runs from DocumentData to the item;
 * - its DocumentMeta row (subject, message, reply-to);
 * - its audit-log rows (names, emails, IP addresses, user agents, typed values), because
 *   DocumentAuditLog.envelope is SET NULL.
 *
 * Call inside the delete transaction, with the envelope delete as `deleteEnvelope`. One minimal
 * DOCUMENT_DELETED record stays (the time, and the deleting user's id; no name, email, IP or user
 * agent), as the retention purge keeps one purge record.
 *
 * Object storage (S3) files are not removed here: production stores files in the database.
 */
export const HARD_DELETE_ENVELOPE_NOT_REMOVED = 'The envelope was not removed; nothing was erased.';

export const hardDeleteEnvelopeWithStoredRows = async <T>(
  tx: Prisma.TransactionClient,
  { envelopeId, actorUserId }: HardDeleteEnvelopeOptions,
  deleteEnvelope: () => Promise<T>,
): Promise<T> => {
  const envelope = await tx.envelope.findUnique({
    where: { id: envelopeId },
    select: { documentMetaId: true, envelopeItems: { select: { documentDataId: true } } },
  });

  const detached = await tx.detachedDocumentData.findMany({
    where: { envelopeId },
    select: { documentDataId: true },
  });

  const candidateIds = [
    ...(envelope?.envelopeItems.map((item) => item.documentDataId) ?? []),
    ...detached.map((row) => row.documentDataId),
  ];

  const linkedElsewhere = await tx.envelopeItem.findMany({
    where: { documentDataId: { in: candidateIds }, envelopeId: { not: envelopeId } },
    select: { documentDataId: true },
  });

  await tx.documentAuditLog.deleteMany({ where: { envelopeId } });

  await tx.documentAuditLog.create({ data: buildHardDeleteRecord({ envelopeId, actorUserId }) });

  const result = await deleteEnvelope();

  // Solid Ten Sign (A2-25 review): erase the stored rows only when the envelope delete really
  // removed this envelope. A conditional delete (for example `deleteMany` with a team filter) can
  // remove nothing when the envelope moved meanwhile; erasing its DocumentData would then cascade
  // to the items and fields of a live envelope. Throwing rolls back the whole transaction.
  const stillThere = await tx.envelope.count({ where: { id: envelopeId } });

  if (stillThere > 0) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: HARD_DELETE_ENVELOPE_NOT_REMOVED });
  }

  if (envelope) {
    await tx.documentMeta.deleteMany({ where: { id: envelope.documentMetaId, envelope: null } });
  }

  await tx.documentData.deleteMany({
    where: {
      id: {
        in: pickDocumentDataToErase(
          candidateIds,
          linkedElsewhere.map((item) => item.documentDataId),
        ),
      },
    },
  });

  await tx.detachedDocumentData.deleteMany({ where: { envelopeId } });

  return result;
};
