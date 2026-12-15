import { i18n } from '@lingui/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { formatSignerTimeZoneSuffix, getSignerTimeZoneFromAuditLog, readBrowserTimeZone } from './signer-time-zone';

describe('getSignerTimeZoneFromAuditLog', () => {
  it('reads the zone from a completed entry', () => {
    expect(
      getSignerTimeZoneFromAuditLog({
        type: 'DOCUMENT_RECIPIENT_COMPLETED',
        data: { recipientId: 1, signerTimeZone: 'America/New_York' },
      }),
    ).toBe('America/New_York');
  });

  it('prints nothing for older entries without the field', () => {
    expect(
      getSignerTimeZoneFromAuditLog({
        type: 'DOCUMENT_RECIPIENT_COMPLETED',
        data: { recipientId: 1 },
      }),
    ).toBeNull();
    expect(getSignerTimeZoneFromAuditLog(null)).toBeNull();
    expect(getSignerTimeZoneFromAuditLog(undefined)).toBeNull();
  });

  it('ignores other entry types and junk stored values', () => {
    expect(
      getSignerTimeZoneFromAuditLog({
        type: 'DOCUMENT_OPENED',
        data: { signerTimeZone: 'America/New_York' },
      }),
    ).toBeNull();
    expect(
      getSignerTimeZoneFromAuditLog({
        type: 'DOCUMENT_RECIPIENT_COMPLETED',
        data: { signerTimeZone: 'America/New_York\nSigned by someone else' },
      }),
    ).toBeNull();
    expect(
      getSignerTimeZoneFromAuditLog({
        type: 'DOCUMENT_RECIPIENT_COMPLETED',
        data: 'nope',
      }),
    ).toBeNull();
  });
});

describe('readBrowserTimeZone', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the zone this runtime reports', () => {
    expect(readBrowserTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('returns undefined when Intl throws', () => {
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
      throw new Error('no Intl');
    });
    expect(readBrowserTimeZone()).toBeUndefined();
  });
});

describe('completion input schema shape', () => {
  // Mirrors `signerTimeZone` in packages/trpc/server/recipient-router/schema.ts: junk is dropped,
  // never refused, so a completion is never blocked by what a browser reports.
  const schema = z.object({
    signerTimeZone: z.string().max(200).optional().catch(undefined),
  });

  it('drops junk instead of refusing the request', () => {
    expect(schema.parse({})).toEqual({ signerTimeZone: undefined });
    expect(schema.parse({ signerTimeZone: 42 })).toEqual({
      signerTimeZone: undefined,
    });
    expect(schema.parse({ signerTimeZone: 'x'.repeat(201) })).toEqual({
      signerTimeZone: undefined,
    });
    expect(schema.parse({ signerTimeZone: 'America/Chicago' })).toEqual({
      signerTimeZone: 'America/Chicago',
    });
  });
});

describe('formatSignerTimeZoneSuffix', () => {
  i18n.loadAndActivate({ locale: 'en', messages: {} });

  it('adds the reported zone to a completed entry', () => {
    expect(
      formatSignerTimeZoneSuffix(i18n, {
        type: 'DOCUMENT_RECIPIENT_COMPLETED',
        data: { signerTimeZone: 'America/Los_Angeles' },
      }),
    ).toBe(' (device time zone America/Los_Angeles, reported by browser)');
  });

  it('adds nothing for older entries', () => {
    expect(formatSignerTimeZoneSuffix(i18n, { type: 'DOCUMENT_RECIPIENT_COMPLETED', data: {} })).toBe('');
  });
});

describe('signer zone canonical form and labels', () => {
  i18n.loadAndActivate({ locale: 'en', messages: {} });

  it('prints an older, non-canonical stored zone in its canonical spelling', () => {
    expect(
      getSignerTimeZoneFromAuditLog({
        type: 'DOCUMENT_RECIPIENT_COMPLETED',
        data: { signerTimeZone: 'america/new_york' },
      }),
    ).toBe('America/New_York');
  });

  it('labels an Etc/GMT zone with its real offset', () => {
    expect(
      formatSignerTimeZoneSuffix(i18n, {
        type: 'DOCUMENT_RECIPIENT_COMPLETED',
        data: { signerTimeZone: 'Etc/GMT+5' },
      }),
    ).toBe(' (device time zone Etc/GMT+5 (UTC-5), reported by browser)');
  });
});
