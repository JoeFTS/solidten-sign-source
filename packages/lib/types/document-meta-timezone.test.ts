import { describe, expect, it } from 'vitest';

import { TIME_ZONES } from '../constants/time-zones';
import { ZDocumentMetaCreateSchema, ZDocumentMetaTimezoneSchema, ZDocumentMetaUpdateSchema } from './document-meta';

describe('ZDocumentMetaTimezoneSchema', () => {
  it('accepts every zone the app offers', () => {
    for (const zone of TIME_ZONES) {
      expect(ZDocumentMetaTimezoneSchema.safeParse(zone).success, zone).toBe(true);
    }
  });

  it('accepts other valid IANA zones and trims them', () => {
    expect(ZDocumentMetaTimezoneSchema.parse('UTC')).toBe('Etc/UTC');
    expect(ZDocumentMetaTimezoneSchema.parse('etc/gmt+5')).toBe('Etc/GMT+5');
    expect(ZDocumentMetaTimezoneSchema.parse('Etc/GMT+5')).toBe('Etc/GMT+5');
    expect(ZDocumentMetaTimezoneSchema.parse('  America/Los_Angeles ')).toBe('America/Los_Angeles');
  });

  it('accepts an empty string ("not set"; the default applies)', () => {
    expect(ZDocumentMetaTimezoneSchema.parse('')).toBe('');
    expect(ZDocumentMetaTimezoneSchema.parse('   ')).toBe('');
  });

  it('refuses a zone that is not a real IANA zone, with a clear message', () => {
    for (const value of ['Not/AZone', 'UTC+3', 'local', 'America/New_York\nX', '<script>', 'x'.repeat(65)]) {
      const result = ZDocumentMetaTimezoneSchema.safeParse(value);

      expect(result.success, value).toBe(false);

      if (!result.success) {
        expect(result.error.issues[0].message).toContain('valid IANA time zone');
      }
    }
  });
});

describe('document meta create and update schemas', () => {
  it('still accept a request without a zone', () => {
    expect(ZDocumentMetaCreateSchema.safeParse({}).success).toBe(true);
    expect(ZDocumentMetaUpdateSchema.safeParse({ subject: 'Hello' }).success).toBe(true);
  });

  it('refuse an invalid zone', () => {
    expect(ZDocumentMetaCreateSchema.safeParse({ timezone: 'Not/AZone' }).success).toBe(false);
    expect(ZDocumentMetaUpdateSchema.safeParse({ timezone: 'Not/AZone' }).success).toBe(false);
  });

  it('pass a valid zone through', () => {
    expect(ZDocumentMetaCreateSchema.parse({ timezone: 'Australia/Melbourne' }).timezone).toBe('Australia/Melbourne');
  });
});
