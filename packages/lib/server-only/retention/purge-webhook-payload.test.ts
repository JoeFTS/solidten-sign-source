import { describe, expect, it } from 'vitest';
import { AppError } from '../../errors/app-error';
import { buildPurgeRecordData } from './purge-record';
import {
  buildPurgeWebhookData,
  buildSamplePurgeWebhookData,
  mayResendStoredPayload,
  parseStoredPurgeWebhookData,
  ZPurgeWebhookDataSchema,
} from './purge-webhook-payload';

describe('buildPurgeWebhookData (A2-39)', () => {
  const record = buildPurgeRecordData({
    settings: { days: 365 },
    envelope: {
      id: 'envelope_123',
      documentId: 42,
      completedAt: new Date('2025-01-02T03:04:05.000Z'),
      recipientCount: 2,
    },
    erasedAuditLogCount: 9,
    deletedObjectCount: 3,
    keptSharedObjectCount: 1,
  });

  it('carries only ids, dates and counts', () => {
    expect(buildPurgeWebhookData(record, new Date('2026-11-24T00:00:00.000Z'))).toEqual({
      id: 42,
      envelopeId: 'envelope_123',
      documentId: 42,
      completedAt: '2025-01-02T03:04:05.000Z',
      purgedAt: '2026-11-24T00:00:00.000Z',
      retentionDays: 365,
      recipientCount: 2,
      erasedAuditLogCount: 9,
      deletedObjectCount: 3,
      keptSharedObjectCount: 1,
    });
  });

  it('holds no string other than the envelope id and the two dates', () => {
    const strings = Object.values(buildPurgeWebhookData(record, new Date())).filter((v) => typeof v === 'string');

    expect(strings).toHaveLength(3);
  });

  it('a resend sends the stored minimal notice again', () => {
    const data = buildPurgeWebhookData(record, new Date());

    expect(parseStoredPurgeWebhookData({ event: 'DOCUMENT_PURGED', payload: data, createdAt: 'x' })).toEqual(data);
  });

  it('a resend refuses a notice stored in the older form with the document title and recipients', () => {
    const older = {
      event: 'DOCUMENT_PURGED',
      payload: {
        ...buildPurgeWebhookData(record, new Date()),
        title: 'Employment contract',
        recipients: [{ name: 'Ann', email: 'ann@example.com' }],
      },
    };

    expect(() => parseStoredPurgeWebhookData(older)).toThrow(AppError);
    expect(() => parseStoredPurgeWebhookData({ payload: { id: 1, title: 'x' } })).toThrow(AppError);
  });

  it('the test event has the same shape as a real notice', () => {
    expect(ZPurgeWebhookDataSchema.strict().safeParse(buildSamplePurgeWebhookData()).success).toBe(true);
  });
});

describe('mayResendStoredPayload (A2-39 review)', () => {
  it('lets other events and minimal purge notices be retried', () => {
    expect(mayResendStoredPayload('DOCUMENT_SENT', { title: 'Contract' })).toBe(true);
    expect(mayResendStoredPayload('DOCUMENT_PURGED', buildSamplePurgeWebhookData())).toBe(true);
  });

  it('never retries a purge notice stored in the old full-document form', () => {
    expect(
      mayResendStoredPayload('DOCUMENT_PURGED', {
        ...buildSamplePurgeWebhookData(),
        title: 'Contract',
        recipients: [{ email: 'a@example.com' }],
      }),
    ).toBe(false);
    expect(mayResendStoredPayload('DOCUMENT_PURGED', { id: 1, title: 'Contract' })).toBe(false);
  });
});
