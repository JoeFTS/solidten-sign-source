import { describe, expect, it } from 'vitest';

import { formatStampWithZone, sanitizeTimeZone } from './solidten-time';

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
