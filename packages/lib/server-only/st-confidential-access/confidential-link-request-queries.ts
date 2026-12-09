import { prisma } from '@documenso/prisma';
import type { Prisma } from '@prisma/client';

import { CONFIDENTIAL_LINK_APPROVAL_SETTLE_MS } from './confidential-link-request-rules';

/** The database form of isConfidentialLinkRequestOpen. */
export const getOpenConfidentialLinkRequestWhere = (
  recipientId: number,
  now: Date = new Date(),
): Prisma.ConfidentialLinkRequestWhereInput => ({ recipientId, approvedAt: null, expiresAt: { gt: now } });

/** The database form of isConfidentialLinkRequestPending. */
export const getPendingConfidentialLinkRequestWhere = (
  recipientId: number,
  now: Date = new Date(),
): Prisma.ConfidentialLinkRequestWhereInput => ({
  recipientId,
  OR: [
    { approvedAt: null, expiresAt: { gt: now } },
    { approvedAt: { gt: new Date(now.getTime() - CONFIDENTIAL_LINK_APPROVAL_SETTLE_MS) } },
  ],
});

/**
 * Ends every open request of this recipient without an approval (expiresAt = now), so the badge,
 * the expired page and the database agree. Kept free of the jobs client: the completed-copy email
 * job calls it after a resend reached the recipient.
 */
export const closeOpenConfidentialLinkRequests = async (recipientId: number) => {
  const now = new Date();

  await prisma.confidentialLinkRequest.updateMany({
    where: getOpenConfidentialLinkRequestWhere(recipientId, now),
    data: { expiresAt: now },
  });
};
