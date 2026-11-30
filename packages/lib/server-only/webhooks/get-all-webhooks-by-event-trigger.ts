import { prisma } from '@documenso/prisma';
import type { WebhookTriggerEvents } from '@prisma/client';

import { buildTeamWhereQuery } from '../../utils/teams';
import { isWebhookCreatorStillAllowed } from './webhook-creator-access';

export type GetAllWebhooksByEventTriggerOptions = {
  event: WebhookTriggerEvents;
  userId: number;
  teamId: number;
};

export const getAllWebhooksByEventTrigger = async ({ event, userId, teamId }: GetAllWebhooksByEventTriggerOptions) => {
  const webhooks = await prisma.webhook.findMany({
    where: {
      enabled: true,
      eventTriggers: {
        has: event,
      },
      team: buildTeamWhereQuery({
        teamId,
        userId,
      }),
    },
  });

  // Solid Ten (A2-14): skip webhooks whose creator may no longer manage the team.
  const allowed = await Promise.all(webhooks.map(async (webhook) => isWebhookCreatorStillAllowed(webhook)));

  return webhooks.filter((_, index) => allowed[index]);
};
