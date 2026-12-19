import { prisma } from '@documenso/prisma';

import { logger } from '../../utils/logger';

/**
 * Solid Ten Sign: the event feed of the agent endpoint (`get_events`).
 *
 * Each row is the name of a webhook event, the document it is about and the time. No title,
 * no recipient, no document content. Rows older than 30 days are removed.
 */
const AGENT_EVENT_RETENTION_DAYS = 30;
const PRUNE_ONE_IN = 50;

export const recordAgentEvent = ({ event, data, teamId }: { event: string; data: unknown; teamId: number }) => {
  const envelopeId =
    typeof data === 'object' && data !== null && 'envelopeId' in data && typeof data.envelopeId === 'string'
      ? data.envelopeId
      : null;

  // Never waits and never throws: the feed must not slow down or break the action itself.
  void (async () => {
    // Only a team that has an agent keeps a feed.
    const hasAgent = (await prisma.agentToken.count({ where: { teamId, revokedAt: null } })) > 0;

    if (!hasAgent) {
      return;
    }

    await prisma.agentEvent.create({ data: { teamId, event, envelopeId } });

    if (Math.floor(Math.random() * PRUNE_ONE_IN) === 0) {
      await prisma.agentEvent.deleteMany({
        where: { createdAt: { lt: new Date(Date.now() - AGENT_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000) } },
      });
    }
  })().catch((err) => {
    logger.warn({ msg: 'Failed to record agent event', event, teamId, err });
  });
};

export const findAgentEvents = async ({
  teamId,
  since,
  envelopeId,
  limit,
}: {
  teamId: number;
  since?: Date;
  envelopeId?: string;
  limit: number;
}) =>
  await prisma.agentEvent.findMany({
    where: {
      teamId,
      envelopeId,
      createdAt: since ? { gt: since } : undefined,
    },
    select: { id: true, event: true, envelopeId: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
