import { setupI18n } from '@lingui/core';
import { describe, expect, it } from 'vitest';

import { DOCUMENT_AUDIT_LOG_TYPE, ZDocumentAuditLogSchema } from '../types/document-audit-logs';
import { formatDocumentAuditLogAction } from './document-audit-logs';
import { getAuditLogTypeHeading } from './opened-by-signer';

const i18n = setupI18n({ locale: 'en', messages: { en: {} } });

const viewedRow = (data: Record<string, unknown>) =>
  ZDocumentAuditLogSchema.parse({
    id: 'log_1',
    createdAt: new Date(),
    envelopeId: 'envelope_1',
    name: 'Ada Signer',
    email: 'ada@example.com',
    userId: null,
    type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_VIEWED,
    data: {
      recipientEmail: 'ada@example.com',
      recipientName: 'Ada Signer',
      recipientId: 1,
      recipientRole: 'SIGNER',
      accessAuth: [],
      ...data,
    },
  });

describe('DOCUMENT_VIEWED wording', () => {
  it('says only that the link was requested for a row written with NEXT_PRIVATE_ST_OPENED_BY_SIGNER on', () => {
    const row = viewedRow({ linkRequestOnly: true });

    expect(formatDocumentAuditLogAction(i18n, row).description).toBe('The signing link for Ada Signer was requested');
    expect(getAuditLogTypeHeading(row)).toBe('SIGNING LINK REQUESTED');
  });

  it('keeps the upstream wording for older rows', () => {
    const row = viewedRow({});

    expect(formatDocumentAuditLogAction(i18n, row).description).toBe('Ada Signer viewed the document');
    expect(getAuditLogTypeHeading(row)).toBe('DOCUMENT VIEWED');
  });
});
