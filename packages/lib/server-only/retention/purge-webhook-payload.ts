import { z } from 'zod';

import { AppError, AppErrorCode } from '../../errors/app-error';
import type { buildPurgeRecordData } from './purge-record';

/**
 * Solid Ten (A2-39): the DOCUMENT_PURGED webhook carries only what the kept purge record carries:
 * ids, dates and counts. No title, no recipient names or emails, no document metadata. The queued
 * job row, the webhook call log and every retry then hold no more than the kept record, so a purge
 * does not store the purged personal data again.
 */
export const buildPurgeWebhookData = (
  record: ReturnType<typeof buildPurgeRecordData>,
  purgedAt: Date,
): TPurgeWebhookData => ({
  id: record.documentId,
  envelopeId: record.envelopeId,
  documentId: record.documentId,
  completedAt: record.completedAt || null,
  purgedAt: purgedAt.toISOString(),
  retentionDays: record.days,
  recipientCount: record.recipientCount,
  erasedAuditLogCount: record.erasedAuditLogCount,
  deletedObjectCount: record.deletedObjectCount,
  keptSharedObjectCount: record.keptSharedObjectCount,
});

export const ZPurgeWebhookDataSchema = z.object({
  id: z.number(),
  envelopeId: z.string(),
  documentId: z.number(),
  completedAt: z.string().nullable(),
  purgedAt: z.string(),
  retentionDays: z.number(),
  recipientCount: z.number(),
  erasedAuditLogCount: z.number(),
  deletedObjectCount: z.number(),
  keptSharedObjectCount: z.number(),
});

export type TPurgeWebhookData = z.infer<typeof ZPurgeWebhookDataSchema>;

/** What a test event for DOCUMENT_PURGED sends: the same shape as a real purge notice. */
export const buildSamplePurgeWebhookData = (now = new Date()): TPurgeWebhookData => ({
  id: 10,
  envelopeId: 'env_123',
  documentId: 10,
  completedAt: new Date(now.getTime() - 400 * 24 * 60 * 60 * 1000).toISOString(),
  purgedAt: now.toISOString(),
  retentionDays: 365,
  recipientCount: 1,
  erasedAuditLogCount: 6,
  deletedObjectCount: 2,
  keptSharedObjectCount: 0,
});

/**
 * The inner data of a stored DOCUMENT_PURGED call, for a resend. A call stored in the older form
 * (the whole document, with title and recipients) is not sent again, so a resend never copies the
 * purged personal data into a new job row and call log.
 */
export const parseStoredPurgeWebhookData = (requestBody: unknown): TPurgeWebhookData => {
  const parsed = z.object({ payload: ZPurgeWebhookDataSchema.strict() }).safeParse(requestBody);

  if (!parsed.success) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'This purge notice was stored in an older form and cannot be sent again.',
    });
  }

  return parsed.data.payload;
};

/**
 * Solid Ten Sign (A2-39 review): a stored call may be sent again (retry sweep) only when it is
 * not a purge notice, or when it is a purge notice in the minimal form. A purge notice stored in
 * the older full-document form holds the title and the recipients; it is never sent again.
 */
export const mayResendStoredPayload = (event: string, payload: unknown) =>
  event !== 'DOCUMENT_PURGED' || ZPurgeWebhookDataSchema.strict().safeParse(payload).success;
