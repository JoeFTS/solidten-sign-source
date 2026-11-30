import type { Prisma } from '@prisma/client';
import { DocumentStatus } from '@prisma/client';

import { lockPendingEnvelope } from '../envelope/envelope-transition-lock';

/**
 * Solid Ten Sign (audit 2, A2-20): adding a recipient takes the envelope lock and refuses when
 * the envelope is no longer a draft or a pending document, or when it is waiting for its seal
 * (every signer signed, or one declined). Before this a bare row lock was taken with no check,
 * so a recipient added while the seal ran ended up NOT_SIGNED on a COMPLETED document and
 * outside the sealed certificate.
 *
 * The check runs on the status read under the lock, so a seal that commits between the
 * caller's unlocked `completedAt` read and this lock is seen here.
 */
export const lockEnvelopeForRecipientAdd = async (tx: Prisma.TransactionClient, envelopeId: string) =>
  await lockPendingEnvelope(tx, envelopeId, {
    refuseWhenAwaitingSeal: true,
    allowedStatuses: [DocumentStatus.DRAFT, DocumentStatus.PENDING],
  });
