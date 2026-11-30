import { WebhookCallStatus, WebhookTriggerEvents } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  buildSkippedWebhookCallData,
  WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE,
  webhookSaveCreatorChange,
} from './webhook-creator-paused';

describe('buildSkippedWebhookCallData (A2-14 review)', () => {
  const call = buildSkippedWebhookCallData({
    url: 'https://example.com/hook',
    event: WebhookTriggerEvents.DOCUMENT_SENT,
    requestBody: { event: 'DOCUMENT_SENT', payload: {} },
    webhookId: 'wh_1',
    attempt: 3,
  });

  it('is a final failed call: the retry sweep never picks it up again', () => {
    expect(call.status).toBe(WebhookCallStatus.FAILED);
    expect(call.nextAttemptAt).toBeNull();
  });

  it('says in the call log why nothing was sent', () => {
    expect(call.responseBody).toEqual({ skipped: true, reason: WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE });
    expect(WEBHOOK_CREATOR_LOST_ACCESS_MESSAGE).toContain('can no longer manage this team');
    expect(call.attempt).toBe(3);
  });
});

describe('webhookSaveCreatorChange (A2-14 review 2)', () => {
  it('keeps the creator when an admin or manager saves a webhook that is not paused', () => {
    expect(webhookSaveCreatorChange({ creatorStillAllowed: true, savedByUserId: 7 })).toEqual({});
  });

  it('makes the person who saves a paused webhook its creator', () => {
    expect(webhookSaveCreatorChange({ creatorStillAllowed: false, savedByUserId: 7 })).toEqual({
      user: { connect: { id: 7 } },
    });
  });
});
