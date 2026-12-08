import { setupI18n } from '@lingui/core';
import { EnvelopeType } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { ZDocumentEmailSettingsLenientRequestSchema } from '../../types/document-email';
import { formatDocumentAuditLogAction, parseDocumentAuditLogData } from '../../utils/document-audit-logs';
import { buildLinkOnlyChangeAuditLog } from './link-only-change-audit';

const storedRow = (type: string, data: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  ({
    id: 'log_1',
    envelopeId: 'envelope_1',
    createdAt: new Date('2026-12-08T10:00:00Z'),
    type,
    data,
    name: 'Owner',
    email: 'owner@example.com',
    userId: 7,
    userAgent: 'test',
    ipAddress: '127.0.0.1',
  }) as Parameters<typeof parseDocumentAuditLogData>[0];

describe('parseDocumentAuditLogData with an entry this build cannot read', () => {
  it('returns a stand-in that keeps who, when and the stored type', () => {
    const parsed = parseDocumentAuditLogData(storedRow('SOME_TYPE_FROM_A_NEWER_BUILD', { anything: 1 }));

    expect(parsed.type).toBe('ST_UNRECOGNISED_EVENT');
    expect(parsed.data).toEqual({ storedType: 'SOME_TYPE_FROM_A_NEWER_BUILD' });
    expect(parsed.email).toBe('owner@example.com');
    expect(parsed.createdAt).toEqual(new Date('2026-12-08T10:00:00Z'));
  });

  it('still refuses a known type whose data is damaged', () => {
    expect(() =>
      parseDocumentAuditLogData(storedRow('DOCUMENT_CONFIDENTIAL_OPTION_UPDATED', { isEnabled: 'yes' })),
    ).toThrow('Migration required');
  });

  it('still reads a valid entry as its own type', () => {
    const parsed = parseDocumentAuditLogData(
      storedRow('DOCUMENT_CONFIDENTIAL_OPTION_UPDATED', { isEnabled: true, documentStatus: 'COMPLETED' }),
    );

    expect(parsed.type).toBe('DOCUMENT_CONFIDENTIAL_OPTION_UPDATED');
  });

  it('is shown as a plain line naming the stored type', () => {
    const i18n = setupI18n({ locale: 'en', messages: { en: {} } });
    const parsed = parseDocumentAuditLogData(storedRow('SOME_TYPE_FROM_A_NEWER_BUILD', {}));

    expect(formatDocumentAuditLogAction(i18n, parsed).description).toContain('SOME_TYPE_FROM_A_NEWER_BUILD');
  });
});

describe('buildLinkOnlyChangeAuditLog', () => {
  const envelope = { id: 'envelope_1', type: EnvelopeType.DOCUMENT, status: 'COMPLETED' as const };

  it('records turning the option on and off', () => {
    const on = buildLinkOnlyChangeAuditLog({
      envelope,
      storedEmailSettings: { documentCompleted: true },
      nextEmailSettings: { documentCompleted: true, completedCopyLinkOnly: true },
    });
    const off = buildLinkOnlyChangeAuditLog({
      envelope,
      storedEmailSettings: { completedCopyLinkOnly: true },
      nextEmailSettings: { completedCopyLinkOnly: false },
    });

    expect(on?.type).toBe('DOCUMENT_CONFIDENTIAL_OPTION_UPDATED');
    expect(on?.data).toEqual({ isEnabled: true, documentStatus: 'COMPLETED' });
    expect(off?.data).toEqual({ isEnabled: false, documentStatus: 'COMPLETED' });
  });

  it('records nothing when the choice stays, when settings are not sent, and for templates', () => {
    expect(
      buildLinkOnlyChangeAuditLog({
        envelope,
        storedEmailSettings: { completedCopyLinkOnly: true },
        nextEmailSettings: { completedCopyLinkOnly: true, documentCompleted: false },
      }),
    ).toBeNull();
    expect(
      buildLinkOnlyChangeAuditLog({
        envelope,
        storedEmailSettings: {},
        nextEmailSettings: { completedCopyLinkOnly: false },
      }),
    ).toBeNull();
    expect(
      buildLinkOnlyChangeAuditLog({
        envelope,
        storedEmailSettings: { completedCopyLinkOnly: true },
        nextEmailSettings: undefined,
      }),
    ).toBeNull();
    expect(
      buildLinkOnlyChangeAuditLog({
        envelope: { ...envelope, type: EnvelopeType.TEMPLATE },
        storedEmailSettings: {},
        nextEmailSettings: { completedCopyLinkOnly: true },
      }),
    ).toBeNull();
  });
});

describe('ZDocumentEmailSettingsLenientRequestSchema (API v1 and embedding)', () => {
  it('refuses a link-only value that is not a boolean', () => {
    for (const value of ['yes', 'false', 'true', 1, null, {}]) {
      expect(ZDocumentEmailSettingsLenientRequestSchema.safeParse({ completedCopyLinkOnly: value }).success).toBe(
        false,
      );
    }
  });

  it('keeps an explicit false and an explicit true', () => {
    expect(
      ZDocumentEmailSettingsLenientRequestSchema.parse({ completedCopyLinkOnly: false }).completedCopyLinkOnly,
    ).toBe(false);
    expect(
      ZDocumentEmailSettingsLenientRequestSchema.parse({ completedCopyLinkOnly: true }).completedCopyLinkOnly,
    ).toBe(true);
  });

  it('keeps upstream behaviour for a bad other key (all reset to defaults), with the link-only choice kept', () => {
    const parsed = ZDocumentEmailSettingsLenientRequestSchema.parse({
      documentCompleted: false,
      recipientSigned: 'not a boolean',
      completedCopyLinkOnly: true,
    });

    expect(parsed.documentCompleted).toBe(true);
    expect(parsed.completedCopyLinkOnly).toBe(true);
  });

  it('leaves the key out when it was not sent', () => {
    expect(ZDocumentEmailSettingsLenientRequestSchema.parse({ documentCompleted: false })).not.toHaveProperty(
      'completedCopyLinkOnly',
    );
  });
});
