import { DocumentStatus, SigningStatus } from '@prisma/client';

/**
 * Solid Ten Sign (A2-31, A2-32): the rules for one recipient expiry. Pure, so they can be tested.
 *
 * - A2-31: a queued expiry job acts only on the recipient's state at the moment it runs: the
 *   current deadline has passed, the envelope is still PENDING, and the recipient has not signed
 *   or rejected. A sender who renewed the deadline (resend) or handed the request over after the
 *   job was queued stops it.
 * - A2-32: one expiry is the recipient plus the deadline that passed. A renewed deadline that
 *   passes again is a new expiry: it gets its own audit entry and its own mails. A re-run of the
 *   same expiry still writes and sends nothing twice.
 */

/** The Prisma `where` for the claim: the same conditions the sweep selects with. */
export const buildExpiryClaimWhere = (recipientId: number, now: Date) => ({
  id: recipientId,
  expirationNotifiedAt: null,
  expiresAt: { not: null, lte: now },
  signingStatus: { notIn: [SigningStatus.SIGNED, SigningStatus.REJECTED] },
  envelope: { status: DocumentStatus.PENDING },
});

export type TExpiryState = {
  expiresAt: Date | null;
  signingStatus: SigningStatus;
  envelopeStatus: DocumentStatus;
};

/** True when the recipient's current deadline has passed on a pending envelope. */
export const isExpiryDue = (state: TExpiryState, now: Date) =>
  state.expiresAt !== null &&
  state.expiresAt.getTime() <= now.getTime() &&
  state.envelopeStatus === DocumentStatus.PENDING &&
  state.signingStatus !== SigningStatus.SIGNED &&
  state.signingStatus !== SigningStatus.REJECTED;

/** The key of one expiry: the recipient and the deadline that passed. */
export const expiryEventKey = (recipientId: number, expiresAt: Date) => `${recipientId}:${expiresAt.toISOString()}`;

export type TExpiredAuditEntry = { createdAt: Date; data: unknown };

/**
 * True when one of the recipient's DOCUMENT_RECIPIENT_EXPIRED entries records this expiry: its
 * `expiredDeadline` is this deadline, or (an entry written before this rule, without the field)
 * it was written after this deadline passed.
 */
export const hasAuditEntryForExpiry = (entries: TExpiredAuditEntry[], expiresAt: Date) =>
  entries.some((entry) => {
    const deadline =
      typeof entry.data === 'object' && entry.data !== null
        ? (entry.data as { expiredDeadline?: unknown }).expiredDeadline
        : undefined;

    if (typeof deadline === 'string') {
      return deadline === expiresAt.toISOString();
    }

    return entry.createdAt.getTime() >= expiresAt.getTime();
  });
