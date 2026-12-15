import { i18n } from '@lingui/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  breakBeforeToKeepTogether,
  formatSignerTimeZoneSuffix,
  getSignerTimeZoneFromAuditLog,
  readBrowserTimeZone,
} from './signer-time-zone';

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

describe('breakBeforeToKeepTogether (audit-log PDF layout)', () => {
  // A fixed-width font: every character is 1 unit wide, and lines wrap at spaces.
  const monospace = (maxWidth: number) => ({
    maxWidth,
    textWidth: (text: string) => text.length,
    lastLineWidth: (text: string) => {
      let line = 0;

      for (const word of text.split(/(?<= )/)) {
        line = line + word.length > maxWidth ? word.length : line + word.length;
      }

      return line;
    },
  });

  const text = 'Jo signed (device time zone Etc/GMT-14 (UTC+14), reported by browser)';
  const zone = 'Etc/GMT-14 (UTC+14)';

  it('puts a line break before the zone when it would not fit, and keeps ASCII', () => {
    const result = breakBeforeToKeepTogether(text, zone, monospace(36));

    expect(result).toBe('Jo signed (device time zone\nEtc/GMT-14 (UTC+14), reported by browser)');
    expect(result).toContain('Etc/GMT-14');
    expect(result).not.toContain('‑');
  });

  it('changes nothing when the zone fits on the current line', () => {
    expect(breakBeforeToKeepTogether(text, zone, monospace(200))).toBe(text);
  });

  it('measures the punctuation right after the zone with it', () => {
    // "Jo signed (device time zone " is 28 wide; the zone is 19, its comma 1: 48 fits, 47 does not.
    expect(breakBeforeToKeepTogether(text, zone, monospace(48))).toBe(text);
    expect(breakBeforeToKeepTogether(text, zone, monospace(47))).toContain('\nEtc/GMT-14');
  });

  it('changes nothing when the zone is not in the text or starts it', () => {
    expect(breakBeforeToKeepTogether('no zone here', zone, monospace(5))).toBe('no zone here');
    expect(breakBeforeToKeepTogether(`${zone} rest`, zone, monospace(5))).toBe(`${zone} rest`);
    expect(breakBeforeToKeepTogether(text, '', monospace(5))).toBe(text);
  });
});
