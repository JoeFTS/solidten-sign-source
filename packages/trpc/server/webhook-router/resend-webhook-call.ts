import { TEAM_MEMBER_ROLE_PERMISSIONS_MAP } from '@documenso/lib/constants/teams';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { jobs } from '@documenso/lib/jobs/client';
import { parseStoredPurgeWebhookData } from '@documenso/lib/server-only/retention/purge-webhook-payload';
import { assertWebhookCreatorStillAllowed } from '@documenso/lib/server-only/webhooks/webhook-creator-paused';
import { ZWebhookPayloadSchema } from '@documenso/lib/types/webhook-payload';
import { buildTeamWhereQuery } from '@documenso/lib/utils/teams';
import { prisma } from '@documenso/prisma';
import { WebhookTriggerEvents } from '@prisma/client';

import { authenticatedProcedure } from '../trpc';
import { ZResendWebhookCallRequestSchema, ZResendWebhookCallResponseSchema } from './resend-webhook-call.types';

export const resendWebhookCallRoute = authenticatedProcedure
  .input(ZResendWebhookCallRequestSchema)
  .output(ZResendWebhookCallResponseSchema)
  .mutation(async ({ input, ctx }) => {
    const { teamId, user } = ctx;
    const { webhookId, webhookCallId } = input;

    ctx.logger.info({
      input: { webhookId, webhookCallId },
    });

    const webhookCall = await prisma.webhookCall.findFirst({
      where: {
        id: webhookCallId,
        webhook: {
          id: webhookId,
          team: buildTeamWhereQuery({
            teamId,
            userId: user.id,
            roles: TEAM_MEMBER_ROLE_PERMISSIONS_MAP.MANAGE_TEAM,
          }),
        },
      },
      // Solid Ten (A2-14 review): the creator check below needs the webhook's owner.
      include: { webhook: { select: { userId: true, teamId: true } } },
    });

    if (!webhookCall) {
      throw new AppError(AppErrorCode.NOT_FOUND);
    }

    // Solid Ten (A2-14 review): a paused webhook says why instead of reporting a queued resend.
    await assertWebhookCreatorStillAllowed(webhookCall.webhook);

    // `requestBody` stores the full delivery envelope; unwrap to the inner
    // document so the handler doesn't wrap it a second time.
    // Solid Ten (A2-39): a purge notice carries ids and counts only, never the document.
    const data =
      webhookCall.event === WebhookTriggerEvents.DOCUMENT_PURGED
        ? parseStoredPurgeWebhookData(webhookCall.requestBody)
        : ZWebhookPayloadSchema.parse(webhookCall.requestBody).payload;

    await jobs.triggerJob({
      name: 'internal.execute-webhook',
      payload: {
        event: webhookCall.event,
        webhookId,
        data,
      },
    });
  });
