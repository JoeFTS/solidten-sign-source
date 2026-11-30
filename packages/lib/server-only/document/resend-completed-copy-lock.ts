import type { Prisma } from '@prisma/client';

/**
 * Solid Ten Sign (A2-36): "Resend signed copy" takes the envelope row lock without waiting.
 *
 * A request that waited for the lock held a database pool connection the whole time. Parallel
 * calls on one document then used up the pool, and the lock holder could not get the connection
 * it needed to finish (quota, organisation limits, job insert): everyone timed out. Now a second
 * request finds the lock taken and is refused at once with "still being sent" (the in-flight
 * rule refuses it anyway once the first one queues its job).
 */

/** Postgres 55P03 lock_not_available: FOR UPDATE NOWAIT found the row locked. */
const LOCK_NOT_AVAILABLE = '55P03';

type TErrorLike = { code?: unknown; message?: unknown; meta?: unknown; cause?: unknown };

/** True when the error is Postgres refusing a NOWAIT lock (also behind Prisma's wrapper). */
export const isLockNotAvailableError = (error: unknown): boolean => {
  let current: unknown = error;

  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    const entry = current as TErrorLike;
    const meta = typeof entry.meta === 'object' && entry.meta !== null ? (entry.meta as { code?: unknown }) : {};

    if (entry.code === LOCK_NOT_AVAILABLE || meta.code === LOCK_NOT_AVAILABLE) {
      return true;
    }

    // Prisma's raw query error (P2010) names the SQLSTATE in its text.
    if (
      entry.code === 'P2010' &&
      typeof entry.message === 'string' &&
      (entry.message.includes(LOCK_NOT_AVAILABLE) || entry.message.includes('could not obtain lock'))
    ) {
      return true;
    }

    current = entry.cause;
  }

  return false;
};

/**
 * Lock the envelope row until the transaction ends, without waiting. Returns false when another
 * transaction holds it. After false the transaction is aborted: the caller must stop.
 */
export const tryLockEnvelopeRowNoWait = async (tx: Prisma.TransactionClient, envelopeId: string) => {
  try {
    await tx.$queryRaw`SELECT "id" FROM "Envelope" WHERE "id" = ${envelopeId} FOR UPDATE NOWAIT`;

    return true;
  } catch (error) {
    if (isLockNotAvailableError(error)) {
      return false;
    }

    throw error;
  }
};
