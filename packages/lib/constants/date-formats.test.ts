import { DateTime, Settings } from 'luxon';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  convertToLocalSystemFormat,
  DATE_FORMATS,
  DEFAULT_DOCUMENT_DATE_FORMAT,
  dateFormatHasZone,
  formatDateFieldStamp,
  VALID_DATE_FORMAT_VALUES,
} from './date-formats';

const ZONE_FORMATS = ['yyyy-MM-dd hh:mm a ZZZZ', 'MM/dd/yyyy hh:mm a ZZZZ'] as const;

// The instant the server stamps: 2026-12-14 23:51 UTC = 03:51 PM PST.
const stampedAt = DateTime.fromISO('2026-12-14T23:51:00.000Z');

// How the server stamps a date field (envelope-signing.ts, complete-document-with-token.ts).
const stamp = (format: string, zone: string) => stampedAt.setZone(zone).toFormat(format);

describe('date formats with a time zone', () => {
  let previousZone: typeof Settings.defaultZone;

  beforeAll(() => {
    // A viewer in New York, a document in Los Angeles.
    previousZone = Settings.defaultZone;
    Settings.defaultZone = 'America/New_York';
  });

  afterAll(() => {
    Settings.defaultZone = previousZone;
  });

  it('keeps the old default format unchanged', () => {
    expect(DEFAULT_DOCUMENT_DATE_FORMAT).toBe('yyyy-MM-dd hh:mm a');
  });

  it('offers the zone formats in the list and the API enum', () => {
    for (const format of ZONE_FORMATS) {
      expect(VALID_DATE_FORMAT_VALUES).toContain(format);
      expect(DATE_FORMATS.map((entry) => entry.value)).toContain(format);
    }
  });

  it('stamps the zone abbreviation', () => {
    expect(stamp('yyyy-MM-dd hh:mm a ZZZZ', 'America/Los_Angeles')).toBe('2026-12-14 03:51 PM PST');
    expect(stamp('MM/dd/yyyy hh:mm a ZZZZ', 'America/Los_Angeles')).toBe('12/14/2026 03:51 PM PST');
    expect(stamp('yyyy-MM-dd hh:mm a ZZZZ', 'Etc/UTC')).toBe('2026-12-14 11:51 PM UTC');
  });

  it('shows a zoned value exactly as stamped, never "Invalid date"', () => {
    for (const format of ZONE_FORMATS) {
      for (const zone of ['America/Los_Angeles', 'Etc/UTC', 'Asia/Tokyo', 'Europe/Berlin']) {
        const customText = stamp(format, zone);

        expect(
          convertToLocalSystemFormat({
            customText,
            dateFormat: format,
            timezone: zone,
          }),
        ).toBe(customText);
      }
    }
  });

  it('still converts old zone-less values to the viewer zone', () => {
    const customText = stamp(DEFAULT_DOCUMENT_DATE_FORMAT, 'America/Los_Angeles');

    expect(customText).toBe('2026-12-14 03:51 PM');
    expect(
      convertToLocalSystemFormat({
        customText,
        dateFormat: DEFAULT_DOCUMENT_DATE_FORMAT,
        timezone: 'America/Los_Angeles',
      }),
    ).toBe('2026-12-14 06:51 PM');

    // A null format (older documents) still parses with the default.
    expect(
      convertToLocalSystemFormat({
        customText,
        dateFormat: null,
        timezone: 'America/Los_Angeles',
      }),
    ).toBe('2026-12-14 06:51 PM');
  });

  it('round-trips every offered format without "Invalid date"', () => {
    for (const { value } of DATE_FORMATS) {
      const customText = stamp(value, 'America/Los_Angeles');

      expect(
        convertToLocalSystemFormat({
          customText,
          dateFormat: value,
          timezone: 'America/Los_Angeles',
        }),
        value,
      ).not.toBe('Invalid date');
    }
  });
});

describe('dateFormatHasZone', () => {
  it('finds zone tokens', () => {
    expect(dateFormatHasZone('yyyy-MM-dd hh:mm a ZZZZ')).toBe(true);
    expect(dateFormatHasZone('yyyy-MM-dd HH:mm z')).toBe(true);
    expect(dateFormatHasZone('yyyy-MM-dd HH:mm ZZ')).toBe(true);
  });

  it('ignores formats without a zone and quoted literals', () => {
    expect(dateFormatHasZone(DEFAULT_DOCUMENT_DATE_FORMAT)).toBe(false);
    expect(dateFormatHasZone('EEEE, MMMM dd, yyyy hh:mm a')).toBe(false);
    expect(dateFormatHasZone("yyyy-MM-dd'T'HH:mm:ss.SSSXXX")).toBe(false);
    expect(dateFormatHasZone("yyyy-MM-dd 'Zulu' HH:mm")).toBe(false);
  });
});

describe('formatDateFieldStamp', () => {
  it('stamps in the document zone', () => {
    expect(formatDateFieldStamp({ timezone: 'America/Los_Angeles', dateFormat: null, now: stampedAt })).toBe(
      '2026-12-14 03:51 PM',
    );
    expect(
      formatDateFieldStamp({ timezone: 'America/Los_Angeles', dateFormat: 'yyyy-MM-dd hh:mm a ZZZZ', now: stampedAt }),
    ).toBe('2026-12-14 03:51 PM PST');
  });

  it('falls back to UTC for a missing or invalid stored zone, never "Invalid DateTime"', () => {
    for (const timezone of [null, undefined, '', 'Not/AZone', 'UTC+3', '  ']) {
      expect(formatDateFieldStamp({ timezone, dateFormat: null, now: stampedAt }), String(timezone)).toBe(
        '2026-12-14 11:51 PM',
      );
      expect(
        formatDateFieldStamp({ timezone, dateFormat: 'yyyy-MM-dd hh:mm a ZZZZ', now: stampedAt }),
        String(timezone),
      ).toBe('2026-12-14 11:51 PM UTC');
    }
  });

  it('uses the default format when none is stored', () => {
    expect(formatDateFieldStamp({ timezone: 'Etc/UTC', dateFormat: '', now: stampedAt })).toBe('2026-12-14 11:51 PM');
  });
});

describe('convertToLocalSystemFormat with an invalid stored zone', () => {
  it('reads the value back in UTC, the zone it was stamped in, instead of "Invalid date"', () => {
    const customText = formatDateFieldStamp({ timezone: 'Not/AZone', dateFormat: null, now: stampedAt });

    const shown = convertToLocalSystemFormat({ customText, dateFormat: null, timezone: 'Not/AZone' });

    expect(shown).not.toBe('Invalid date');
    expect(shown).toBe(convertToLocalSystemFormat({ customText, dateFormat: null, timezone: 'Etc/UTC' }));
  });
});
