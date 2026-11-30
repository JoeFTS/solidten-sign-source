import { WebhookTriggerEvents } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { jobs } from '../../jobs/client';
import { buildSamplePurgeWebhookData } from '../retention/purge-webhook-payload';
import { getWebhookById } from './get-webhook-by-id';
import { generateSampleWebhookPayload } from './trigger/generate-sample-data';
import { assertWebhookCreatorStillAllowed } from './webhook-creator-paused';

export type TriggerTestWebhookOptions = {
  id: string;
  event: WebhookTriggerEvents;
  userId: number;
  teamId: number;
};

export const triggerTestWebhook = async ({ id, event, userId, teamId }: TriggerTestWebhookOptions) => {
  const webhook = await getWebhookById({ id, userId, teamId });

  if (!webhook.enabled) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'Webhook is disabled',
    });
  }

  // Solid Ten (A2-14 review): a paused webhook says why instead of reporting a queued test.
  await assertWebhookCreatorStillAllowed(webhook);

  if (!webhook.eventTriggers.includes(event)) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: `Webhook does not support event: ${event}`,
    });
  }

  // Solid Ten (A2-39): a DOCUMENT_PURGED test event has the real purge notice's shape.
  const sampleData =
    event === WebhookTriggerEvents.DOCUMENT_PURGED
      ? buildSamplePurgeWebhookData()
      : generateSampleWebhookPayload(event, webhook.webhookUrl).payload;

  await jobs.triggerJob({
    name: 'internal.execute-webhook',
    payload: {
      event,
      webhookId: webhook.id,
      data: sampleData,
    },
  });
};
