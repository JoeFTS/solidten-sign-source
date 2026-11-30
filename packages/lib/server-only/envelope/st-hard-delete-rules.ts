import { DOCUMENT_AUDIT_LOG_TYPE } from '../../types/document-audit-logs';

/**
 * Solid Ten Sign (A2-24): the one record a hard delete keeps. It says that the document was
 * deleted, when, and by which user id. No name, email, IP address, user agent or field value.
 * The envelope delete then unlinks it (DocumentAuditLog.envelope is SET NULL).
 */
export const buildHardDeleteRecord = ({
  envelopeId,
  actorUserId,
}: {
  envelopeId: string;
  actorUserId?: number | null;
}) => ({
  envelopeId,
  type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_DELETED,
  data: { type: 'HARD' as const },
  userId: actorUserId ?? null,
  name: null,
  email: null,
  ipAddress: null,
  userAgent: null,
});

/**
 * Solid Ten Sign (A2-25): the stored PDF rows a hard delete erases: every row of the envelope
 * (current and earlier copies) that no other envelope item still points at.
 */
export const pickDocumentDataToErase = (candidateIds: string[], linkedElsewhereIds: string[]) => {
  const keep = new Set(linkedElsewhereIds);

  return [...new Set(candidateIds)].filter((id) => !keep.has(id));
};
