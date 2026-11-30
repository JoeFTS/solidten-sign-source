import type { Prisma, Webhook, WebhookTriggerEvents } from '@prisma/client';
import { WebhookCallStatus } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { isWebhookCreatorStillAllowed } from './webhook-creator-access';

/**
 * Solid Ten (A2-14 review): a webhook whose creator can no longer manage the team is paused, not
 * silently dropped. The pause is visible in three places:
 * - the webhook list and the webhook page show it (`creatorCanManage: false`),
 * - "Test" and "Resend" refuse with this reason instead of reporting success,
 * - a delivery that is skipped writes one FAILED call row with this reason and no next attempt,
 *   so the call log explains the gap and the retry sweep does not pick the call up again.
 *
 * A team admin or manager takes a paused webhook over by saving it (`editWebhook` makes the person
 * who saves it the new creator). A save of a webhook that is not paused keeps its creator.
 */
export const WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE =
  'This webhook is paused because the person who created it can no longer manage this team. A team admin or manager can edit and save the webhook to take it over.';

/** The call row written for a delivery that was skipped because the creator lost access. */
export const buildSkippedWebhookCallData = ({
  url,
  event,
  requestBody,
  webhookId,
  attempt,
}: {
  url: string;
  event: WebhookTriggerEvents;
  requestBody: Prisma.InputJsonValue;
  webhookId: string;
  attempt: number;
}): Prisma.WebhookCallUncheckedCreateInput => ({
  url,
  event,
  status: WebhookCallStatus.FAILED,
  requestBody,
  responseCode: 0,
  responseBody: { skipped: true, reason: WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE },
  webhookId,
  attempt,
  // Final: never retried. The sweep only picks calls with a next attempt.
  nextAttemptAt: null,
});

export const assertWebhookCreatorStillAllowed = async (webhook: Pick<Webhook, 'userId' | 'teamId'>) => {
  if (!(await isWebhookCreatorStillAllowed(webhook))) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE,
      userMessage: WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE,
      statusCode: 400,
    });
  }
};

/** Adds `creatorCanManage` to each webhook so the settings pages can show the pause. */
export const withWebhookCreatorAccess = async <T extends Pick<Webhook, 'userId' | 'teamId'>>(webhooks: T[]) =>
  await Promise.all(
    webhooks.map(async (webhook) => ({
      ...webhook,
      creatorCanManage: await isWebhookCreatorStillAllowed(webhook),
    })),
  );

/**
 * Solid Ten (A2-14 review 2): the creator change a save makes. Only a save of a PAUSED webhook
 * (its creator can no longer manage the team) moves the creator to the person who saves it. An
 * ordinary edit by another admin or manager keeps the creator, so the webhook does not pause later
 * because the editor, not the creator, lost the manage role.
 */
export const webhookSaveCreatorChange = ({
  creatorStillAllowed,
  savedByUserId,
}: {
  creatorStillAllowed: boolean;
  savedByUserId: number;
}): Pick<Prisma.WebhookUpdateInput, 'user'> =>
  creatorStillAllowed ? {} : { user: { connect: { id: savedByUserId } } };
