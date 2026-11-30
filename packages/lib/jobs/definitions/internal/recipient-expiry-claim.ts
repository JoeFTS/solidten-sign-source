import { prisma } from '@documenso/prisma';

import { DOCUMENT_AUDIT_LOG_TYPE } from '../../../types/document-audit-logs';
import { hasAuditEntryForExpiry, isExpiryDue } from './recipient-expiry-event';

/** A live expiry job writes its audit entry within seconds of its claim. */
const ABANDONED_CLAIM_MS = 60_000;

/**
 * Solid Ten: true when the recipient was claimed for expiry more than a minute ago but no
 * DOCUMENT_RECIPIENT_EXPIRED entry exists: the job that claimed it died before it recorded its
 * claim, and its re-run should carry on instead of skipping the recipient for good.
 */
export const isAbandonedExpiryClaim = async (recipientId: number) => {
  const recipient = await prisma.recipient.findUnique({
    where: { id: recipientId },
    select: {
      envelopeId: true,
      expiresAt: true,
      expirationNotifiedAt: true,
      signingStatus: true,
      envelope: { select: { status: true } },
    },
  });

  // Solid Ten Sign (A2-31): only while the current deadline has passed on a pending envelope; a
  // renewal or a handover after the claim stops the take-over.
  if (
    !recipient?.expirationNotifiedAt ||
    !recipient.expiresAt ||
    !isExpiryDue(
      {
        expiresAt: recipient.expiresAt,
        signingStatus: recipient.signingStatus,
        envelopeStatus: recipient.envelope.status,
      },
      new Date(),
    ) ||
    Date.now() - recipient.expirationNotifiedAt.getTime() < ABANDONED_CLAIM_MS
  ) {
    return false;
  }

  // Solid Ten Sign (A2-32): an entry for an earlier expiry of the same recipient does not count.
  const entries = await prisma.documentAuditLog.findMany({
    where: {
      envelopeId: recipient.envelopeId,
      type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_EXPIRED,
      data: { path: ['recipientId'], equals: recipientId },
    },
    select: { createdAt: true, data: true },
  });

  return !hasAuditEntryForExpiry(entries, recipient.expiresAt);
};
