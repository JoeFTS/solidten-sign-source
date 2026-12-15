import { describe, expect, it } from 'vitest';

import {
  canonicalizeTimeZone,
  describeTimeZone,
  formatStampWithZone,
  resolveDocumentTimeZone,
  sanitizeTimeZone,
} from './solidten-time';

// 2026-12-14 23:51:22 UTC = 03:51:22 PM PST the same day.
const winter = new Date('2026-12-14T23:51:22.000Z');
// 2026-07-01 18:05:09 UTC = 11:05:09 AM PDT.
const summer = new Date('2026-07-01T18:05:09.000Z');
// 2026-12-15 01:10:00 UTC = 2026-12-14 05:10 PM PST (the UTC date is the next day).
const crossDay = new Date('2026-12-15T01:10:00.000Z');

describe('formatStampWithZone (long)', () => {
  it('shows the document zone with its abbreviation and UTC', () => {
    expect(formatStampWithZone(winter, { timeZone: 'America/Los_Angeles' })).toBe(
      '2026-12-14 03:51:22 PM PST (23:51:22 UTC)',
    );
  });

  it('follows daylight saving time', () => {
    expect(formatStampWithZone(summer, { timeZone: 'America/Los_Angeles' })).toBe(
      '2026-07-01 11:05:09 AM PDT (18:05:09 UTC)',
    );
    expect(formatStampWithZone(summer, { timeZone: 'America/New_York' })).toBe(
      '2026-07-01 02:05:09 PM EDT (18:05:09 UTC)',
    );
  });

  it('prints the full UTC date when the two dates differ', () => {
    expect(formatStampWithZone(crossDay, { timeZone: 'America/Los_Angeles' })).toBe(
      '2026-12-14 05:10:00 PM PST (2026-12-15 01:10:00 UTC)',
    );
  });

  it('uses an offset label for zones without a US abbreviation', () => {
    expect(formatStampWithZone(winter, { timeZone: 'Asia/Tokyo' })).toBe(
      '2026-12-15 08:51:22 AM GMT+9 (2026-12-14 23:51:22 UTC)',
    );
  });

  it('shows UTC only, labelled, for a document without a zone', () => {
    expect(formatStampWithZone(winter)).toBe('2026-12-14 11:51:22 PM UTC');
    expect(formatStampWithZone(winter, { timeZone: null })).toBe('2026-12-14 11:51:22 PM UTC');
    expect(formatStampWithZone(winter, { timeZone: '' })).toBe('2026-12-14 11:51:22 PM UTC');
  });

  it('shows UTC only for a UTC document zone', () => {
    expect(formatStampWithZone(winter, { timeZone: 'Etc/UTC' })).toBe('2026-12-14 11:51:22 PM UTC');
    expect(formatStampWithZone(winter, { timeZone: 'UTC' })).toBe('2026-12-14 11:51:22 PM UTC');
  });

  it('falls back to UTC only for an invalid zone', () => {
    expect(formatStampWithZone(winter, { timeZone: 'Mars/Olympus_Mons' })).toBe('2026-12-14 11:51:22 PM UTC');
    expect(formatStampWithZone(winter, { timeZone: 'PST\n(fake)' })).toBe('2026-12-14 11:51:22 PM UTC');
  });

  it('can put the UTC part on its own line', () => {
    expect(
      formatStampWithZone(winter, {
        timeZone: 'America/Los_Angeles',
        utcOnNewLine: true,
      }),
    ).toBe('2026-12-14 03:51:22 PM PST\n(23:51:22 UTC)');
    expect(formatStampWithZone(winter, { utcOnNewLine: true })).toBe('2026-12-14 11:51:22 PM UTC');
  });

  it('returns an empty string for an invalid date', () => {
    expect(
      formatStampWithZone(new Date('nope'), {
        timeZone: 'America/Los_Angeles',
      }),
    ).toBe('');
  });
});

describe('formatStampWithZone (short)', () => {
  it('formats audit-log rows', () => {
    expect(
      formatStampWithZone(winter, {
        timeZone: 'America/Los_Angeles',
        style: 'short',
      }),
    ).toBe('12/14/2026, 3:51 PM PST (23:51 UTC)');
    expect(
      formatStampWithZone(crossDay, {
        timeZone: 'America/Los_Angeles',
        style: 'short',
      }),
    ).toBe('12/14/2026, 5:10 PM PST (12/15/2026 01:10 UTC)');
    expect(formatStampWithZone(winter, { style: 'short' })).toBe('12/14/2026, 11:51 PM UTC');
  });
});

describe('sanitizeTimeZone', () => {
  it('accepts real IANA zones', () => {
    expect(sanitizeTimeZone('America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(sanitizeTimeZone('Europe/Berlin')).toBe('Europe/Berlin');
    expect(sanitizeTimeZone('America/Argentina/Buenos_Aires')).toBe('America/Argentina/Buenos_Aires');
    expect(sanitizeTimeZone('Etc/GMT+5')).toBe('Etc/GMT+5');
    expect(sanitizeTimeZone('UTC')).toBe('UTC');
    expect(sanitizeTimeZone('  Asia/Tokyo  ')).toBe('Asia/Tokyo');
  });

  it('refuses junk', () => {
    expect(sanitizeTimeZone(undefined)).toBeNull();
    expect(sanitizeTimeZone(null)).toBeNull();
    expect(sanitizeTimeZone(42)).toBeNull();
    expect(sanitizeTimeZone({ zone: 'UTC' })).toBeNull();
    expect(sanitizeTimeZone('')).toBeNull();
    expect(sanitizeTimeZone('Not/AZone')).toBeNull();
    expect(sanitizeTimeZone('America/Los_Angeles\nSigned by: someone else')).toBeNull();
    expect(sanitizeTimeZone('<script>alert(1)</script>')).toBeNull();
    expect(sanitizeTimeZone('America/Los Angeles')).toBeNull();
    expect(sanitizeTimeZone('A'.repeat(65))).toBeNull();
    expect(sanitizeTimeZone(`America/${'X'.repeat(100)}`)).toBeNull();
    // Fixed offsets are not IANA zone names.
    expect(sanitizeTimeZone('+05:00')).toBeNull();
    expect(sanitizeTimeZone('UTC+5')).toBeNull();
  });
});

describe('resolveDocumentTimeZone', () => {
  it('keeps a valid zone (trimmed)', () => {
    expect(resolveDocumentTimeZone('America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(resolveDocumentTimeZone('  Asia/Tokyo ')).toBe('Asia/Tokyo');
  });

  it('falls back to UTC for a missing or invalid zone', () => {
    for (const value of [null, undefined, '', '   ', 'Not/AZone', 'UTC+3', 'local', 42, '<script>']) {
      expect(resolveDocumentTimeZone(value), String(value)).toBe('Etc/UTC');
    }
  });
});

describe('canonicalizeTimeZone', () => {
  it('maps case and old link names to the canonical name', () => {
    expect(canonicalizeTimeZone('america/new_york')).toBe('America/New_York');
    expect(canonicalizeTimeZone('US/Eastern')).toBe('America/New_York');
    expect(canonicalizeTimeZone('asia/kolkata')).toBe('Asia/Kolkata');
    expect(canonicalizeTimeZone('etc/gmt+5')).toBe('Etc/GMT+5');
    expect(canonicalizeTimeZone('utc')).toBe('UTC');
    expect(canonicalizeTimeZone('  America/Chicago  ')).toBe('America/Chicago');
    expect(canonicalizeTimeZone('Europe/Paris\r\n')).toBe('Europe/Paris');
  });

  it('keeps canonical names unchanged', () => {
    for (const zone of [
      'America/Los_Angeles',
      'Asia/Kolkata',
      'America/Argentina/Buenos_Aires',
      'Europe/Kyiv',
      'Etc/GMT+5',
      'Etc/UTC',
      'UTC',
      // Valid old names that are not in the app's list keep their name.
      'Asia/Calcutta',
      'America/Argentina/ComodRivadavia',
    ]) {
      expect(canonicalizeTimeZone(zone)).toBe(zone);
    }
  });

  it('still rejects junk', () => {
    for (const value of [
      'Not/AZone',
      'America/New_York\nSigned by someone else',
      '../../etc/passwd',
      'x'.repeat(100),
      7,
      null,
    ]) {
      expect(canonicalizeTimeZone(value)).toBeNull();
    }
  });
});

describe('describeTimeZone', () => {
  it('adds the real offset to Etc/GMT zones (the POSIX sign is inverted)', () => {
    expect(describeTimeZone('Etc/GMT+5')).toBe('Etc/GMT+5 (UTC-5)');
    expect(describeTimeZone('Etc/GMT-14')).toBe('Etc/GMT-14 (UTC+14)');
  });

  it('leaves other zones unchanged', () => {
    for (const zone of ['America/New_York', 'Etc/UTC', 'Etc/GMT', 'Etc/GMT+0', 'UTC']) {
      expect(describeTimeZone(zone)).toBe(zone);
    }
  });
});
