import { DocumentDistributionMethod } from '@prisma/client';
import { DateTime, IANAZone } from 'luxon';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { convertToLocalSystemFormat, formatDateFieldStamp } from '../constants/date-formats';
import { TIME_ZONES } from '../constants/time-zones';
import { ZDocumentMetaTimezoneSchema, ZDocumentMetaUpdateSchema } from '../types/document-meta';
import { extractDerivedDocumentMeta, resolveDirectTemplateStampMeta } from './document';
import { generateDefaultOrganisationSettings } from './organisations';
import {
  formatScheduledSendTime,
  getDefaultScheduledSendLocalDateTime,
  resolveScheduledSendTime,
} from './scheduled-send';
import { describeSignerTimeZone, getSignerTimeZoneFromAuditLog } from './signer-time-zone';
import { extractDerivedTeamSettings, generateDefaultTeamSettings } from './teams';
import {
  canonicalizeTimeZoneSpelling,
  checkTimeZoneInput,
  describeStoredTimeZone,
  describeTimeZone,
  findInvalidStoredTimeZone,
  findOfferedTimeZone,
  isTimeZoneNotSet,
  isTimeZoneValidationError,
  isValidTimeZone,
  pickFirstSetTimeZone,
  readBrowserOfferedTimeZone,
  readBrowserTimeZone,
  repairStoredDefaultTimeZone,
  repairStoredTimeZone,
  resolveDirectTemplateTimeZone,
  resolveDocumentTimeZone,
  resolveFirstSetTimeZone,
  resolveRuntimeDisplayTimeZone,
  TIME_ZONE_VALIDATION_MESSAGE,
  toRuntimeTimeZone,
  toTimeZoneFormValue,
  validateTimeZone,
  ZDefaultTimeZoneInputSchema,
  ZTimeZoneFormValueSchema,
  ZTimeZoneInputSchema,
} from './time-zone';

// Values stored before zones were validated (from the independent tests).
const STORED_JUNK = ['Not/AZone', 'UTC+3', '+03:00', 'local', 'system', '<script>', 'x'.repeat(65)];

const RealDateTimeFormat = Intl.DateTimeFormat;

/**
 * Simulates a browser whose zone data is older than the server's: Intl throws RangeError for these
 * zones, exactly what an old ICU does. Luxon's `IANAZone.isValidZone` asks Intl on every call.
 */
const simulateOldZoneData = (unknownZones: string[], reported?: string) => {
  const unknown = new Set(unknownZones.map((zone) => zone.toLowerCase()));

  const FakeDateTimeFormat = function (locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
    if (options?.timeZone && unknown.has(options.timeZone.toLowerCase())) {
      throw new RangeError(`Invalid time zone specified: ${options.timeZone}`);
    }

    const formatter = new RealDateTimeFormat(locales, options);

    if (reported === undefined || options?.timeZone) {
      return formatter;
    }

    return {
      ...formatter,
      format: formatter.format.bind(formatter),
      formatToParts: formatter.formatToParts.bind(formatter),
      resolvedOptions: () => ({ ...formatter.resolvedOptions(), timeZone: reported }),
    };
  } as unknown as typeof Intl.DateTimeFormat;

  FakeDateTimeFormat.supportedLocalesOf = RealDateTimeFormat.supportedLocalesOf;

  Intl.DateTimeFormat = FakeDateTimeFormat;
  // luxon caches zones it has seen; the simulated runtime must start without them.
  IANAZone.resetCache();
};

const simulateBrowserReportedZone = (reported: string) => {
  const FakeDateTimeFormat = function (locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
    const formatter = new RealDateTimeFormat(locales, options);

    if (options?.timeZone) {
      return formatter;
    }

    return {
      ...formatter,
      format: formatter.format.bind(formatter),
      resolvedOptions: () => ({ ...formatter.resolvedOptions(), timeZone: reported }),
    };
  } as unknown as typeof Intl.DateTimeFormat;

  FakeDateTimeFormat.supportedLocalesOf = RealDateTimeFormat.supportedLocalesOf;

  Intl.DateTimeFormat = FakeDateTimeFormat;
};

afterEach(() => {
  Intl.DateTimeFormat = RealDateTimeFormat;
  IANAZone.resetCache();
});

describe('role 1: validity and spelling come from the bundled table only', () => {
  it('gives table zones the table spelling in any letter case', () => {
    expect(validateTimeZone('america/new_york')).toBe('America/New_York');
    expect(validateTimeZone('ETC/UTC')).toBe('Etc/UTC');
    expect(validateTimeZone('  America/Chicago  ')).toBe('America/Chicago');
    expect(validateTimeZone('Europe/Paris\r\n')).toBe('Europe/Paris');
    expect(validateTimeZone('etc/gmt+5')).toBe('Etc/GMT+5');
  });

  it('maps old names, including the names older browsers report', () => {
    expect(validateTimeZone('Asia/Calcutta')).toBe('Asia/Kolkata');
    expect(validateTimeZone('asia/calcutta')).toBe('Asia/Kolkata');
    expect(validateTimeZone('Europe/Kiev')).toBe('Europe/Kyiv');
    expect(validateTimeZone('Asia/Saigon')).toBe('Asia/Ho_Chi_Minh');
    expect(validateTimeZone('America/Godthab')).toBe('America/Nuuk');
    expect(validateTimeZone('America/Buenos_Aires')).toBe('America/Argentina/Buenos_Aires');
    expect(validateTimeZone('Africa/Asmera')).toBe('Africa/Asmara');
    expect(validateTimeZone('America/Coral_Harbour')).toBe('America/Atikokan');
    expect(validateTimeZone('EST5EDT')).toBe('America/New_York');
    expect(validateTimeZone('UTC')).toBe('Etc/UTC');
    expect(validateTimeZone('GMT')).toBe('Etc/UTC');
    expect(validateTimeZone('America/Argentina/ComodRivadavia')).toBe('America/Argentina/Catamarca');
  });

  it('canonicalizeTimeZoneSpelling (display only) keeps a well-formed name the table does not know', () => {
    expect(canonicalizeTimeZoneSpelling('Etc/GMT+5')).toBe('Etc/GMT+5');
    expect(canonicalizeTimeZoneSpelling('asia/calcutta')).toBe('Asia/Kolkata');
    expect(canonicalizeTimeZoneSpelling('Not/AZone')).toBe('Not/AZone');
    expect(validateTimeZone('Not/AZone')).toBeNull();
  });

  it('refuses text that cannot be a zone name', () => {
    for (const value of [
      undefined,
      null,
      42,
      { zone: 'UTC' },
      '',
      '   ',
      '+05:00',
      'America/Los Angeles',
      'America/New_York\nSigned by someone else',
      '<script>alert(1)</script>',
      '../../etc/passwd',
      'A'.repeat(65),
    ]) {
      expect(canonicalizeTimeZoneSpelling(value), String(value)).toBeNull();
      expect(validateTimeZone(value), String(value)).toBeNull();
    }
  });

  it('maps every ICU id this runtime knows to a listed zone or a fixed-offset zone', () => {
    const notMapped = Intl.supportedValuesOf('timeZone').filter((zone) => {
      const canonical = validateTimeZone(zone);

      return (
        canonical === null || !(findOfferedTimeZone(canonical) === canonical || /^Etc\/GMT[+-]\d+$/.test(canonical))
      );
    });

    expect(notMapped).toEqual([]);
  });

  it('never asks the runtime: a zone this runtime refuses is still valid', () => {
    simulateOldZoneData(['America/Ciudad_Juarez', 'Europe/Kyiv', 'Etc/GMT+5']);

    expect(validateTimeZone('America/Ciudad_Juarez')).toBe('America/Ciudad_Juarez');
    expect(validateTimeZone('Europe/Kyiv')).toBe('Europe/Kyiv');
    expect(validateTimeZone('etc/gmt+5')).toBe('Etc/GMT+5');
  });

  it('never asks the runtime: a name this runtime accepts but tzdata does not have is refused', () => {
    // Node's ICU accepts these (BST gives Asia/Dhaka); they are not IANA names.
    expect(() => new Intl.DateTimeFormat('en-US', { timeZone: 'BST' })).not.toThrow();
    expect(validateTimeZone('BST')).toBeNull();
    expect(validateTimeZone('SystemV/EST5')).toBeNull();
  });

  it('findOfferedTimeZone gives only listed zones', () => {
    expect(findOfferedTimeZone('asia/calcutta')).toBe('Asia/Kolkata');
    expect(findOfferedTimeZone('Etc/GMT+5')).toBeNull();
    expect(findOfferedTimeZone('Not/AZone')).toBeNull();
    expect(findOfferedTimeZone(undefined)).toBeNull();
  });

  it('treats null, undefined, empty and blank as not set', () => {
    for (const value of [null, undefined, '', ' ', '\t']) {
      expect(isTimeZoneNotSet(value), JSON.stringify(value)).toBe(true);
    }

    expect(isTimeZoneNotSet('Etc/UTC')).toBe(false);
  });
});

describe('role 2: validity and repair', () => {
  it('accepts every zone the app offers, in the list spelling', () => {
    for (const zone of TIME_ZONES) {
      expect(validateTimeZone(zone), zone).toBe(zone);
    }
  });

  it('gives the canonical spelling of a valid zone', () => {
    expect(validateTimeZone('etc/gmt+5')).toBe('Etc/GMT+5');
    expect(validateTimeZone('ETC/GMT-3')).toBe('Etc/GMT-3');
    expect(validateTimeZone('US/Eastern')).toBe('America/New_York');
    expect(validateTimeZone('UTC')).toBe('Etc/UTC');
    expect(validateTimeZone('  Asia/Tokyo  ')).toBe('Asia/Tokyo');
    expect(validateTimeZone('Asia/Calcutta')).toBe('Asia/Kolkata');
  });

  it('maps links of links to the listed zone', () => {
    expect(validateTimeZone('America/Fort_Wayne')).toBe('America/Indiana/Indianapolis');
    expect(validateTimeZone('US/East-Indiana')).toBe('America/Indiana/Indianapolis');
  });

  it('refuses junk and offsets', () => {
    for (const value of [...STORED_JUNK, undefined, null, 42, '', 'UTC+5', 'GMT+3']) {
      expect(validateTimeZone(value), String(value)).toBeNull();
      expect(isValidTimeZone(value), String(value)).toBe(false);
    }
  });

  it('repairStoredTimeZone: invalid becomes Etc/UTC; valid gets its spelling; not set stays', () => {
    for (const value of STORED_JUNK) {
      expect(repairStoredTimeZone(value), value).toBe('Etc/UTC');
    }

    expect(repairStoredTimeZone('America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(repairStoredTimeZone(' Europe/Berlin ')).toBe('Europe/Berlin');
    expect(repairStoredTimeZone('etc/gmt+5')).toBe('Etc/GMT+5');
    expect(repairStoredTimeZone(null)).toBeNull();
    expect(repairStoredTimeZone(undefined)).toBeUndefined();
    expect(repairStoredTimeZone('')).toBe('');
    expect(repairStoredTimeZone('   ')).toBe('');
  });

  it('every repaired value passes the server schema (an editor saves it back)', () => {
    for (const value of [...STORED_JUNK, 'America/Los_Angeles', '', '  ', 'asia/calcutta']) {
      const repaired = repairStoredTimeZone(value);

      expect(ZDocumentMetaTimezoneSchema.safeParse(repaired).success, value).toBe(true);
      expect(ZDocumentMetaUpdateSchema.safeParse({ timezone: repaired }).success, value).toBe(true);
    }
  });

  it('repairStoredDefaultTimeZone: blank means not set (null)', () => {
    expect(repairStoredDefaultTimeZone(null)).toBeNull();
    expect(repairStoredDefaultTimeZone('')).toBeNull();
    expect(repairStoredDefaultTimeZone(' ')).toBeNull();
    expect(repairStoredDefaultTimeZone('Not/AZone')).toBe('Etc/UTC');
    expect(repairStoredDefaultTimeZone('europe/kiev')).toBe('Europe/Kyiv');
  });

  it('findInvalidStoredTimeZone names only set values that are not valid, cut to 64 characters', () => {
    expect(findInvalidStoredTimeZone('Not/AZone')).toBe('Not/AZone');
    expect(findInvalidStoredTimeZone('x'.repeat(80))).toBe(`${'x'.repeat(64)}…`);
    expect(findInvalidStoredTimeZone('America/Ciudad_Juarez')).toBeNull();
    expect(findInvalidStoredTimeZone('etc/gmt+5')).toBeNull();
    expect(findInvalidStoredTimeZone(null)).toBeNull();
    expect(findInvalidStoredTimeZone(' ')).toBeNull();
  });

  it('resolveFirstSetTimeZone: first set candidate wins; invalid gives UTC; it does not fall through', () => {
    expect(resolveFirstSetTimeZone('America/Denver', 'Europe/Berlin')).toBe('America/Denver');
    expect(resolveFirstSetTimeZone(undefined, 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(resolveFirstSetTimeZone('', ' ', null, 'Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(resolveFirstSetTimeZone('Not/AZone', 'Europe/Berlin')).toBe('Etc/UTC');
    expect(resolveFirstSetTimeZone('asia/calcutta')).toBe('Asia/Kolkata');
    expect(resolveFirstSetTimeZone()).toBe('Etc/UTC');
  });
});

describe('write paths store the canonical spelling', () => {
  it('ZTimeZoneInputSchema (tRPC, API v2, embedding): trims, canonicalizes, refuses junk', () => {
    expect(ZTimeZoneInputSchema.parse('etc/gmt+5')).toBe('Etc/GMT+5');
    expect(ZTimeZoneInputSchema.parse('  America/Denver ')).toBe('America/Denver');
    expect(ZTimeZoneInputSchema.parse('Asia/Calcutta')).toBe('Asia/Kolkata');
    expect(ZTimeZoneInputSchema.parse('US/Eastern')).toBe('America/New_York');
    expect(ZTimeZoneInputSchema.parse('')).toBe('');
    expect(ZTimeZoneInputSchema.parse('   ')).toBe('');

    for (const value of STORED_JUNK) {
      const result = ZTimeZoneInputSchema.safeParse(value);

      expect(result.success, value).toBe(false);
      expect(result.success ? '' : result.error.issues[0].message).toBe(TIME_ZONE_VALIDATION_MESSAGE);
    }
  });

  it('the document meta schemas use it', () => {
    expect(ZDocumentMetaUpdateSchema.parse({ timezone: 'europe/kiev' }).timezone).toBe('Europe/Kyiv');
    expect(ZDocumentMetaUpdateSchema.parse({}).timezone).toBeUndefined();
    expect(ZDocumentMetaUpdateSchema.safeParse({ timezone: 'Not/AZone' }).success).toBe(false);
  });

  it('ZDefaultTimeZoneInputSchema (org and team settings): blank is stored as null', () => {
    expect(ZDefaultTimeZoneInputSchema.parse(undefined)).toBeUndefined();
    expect(ZDefaultTimeZoneInputSchema.parse(null)).toBeNull();
    expect(ZDefaultTimeZoneInputSchema.parse('')).toBeNull();
    expect(ZDefaultTimeZoneInputSchema.parse(' ')).toBeNull();
    expect(ZDefaultTimeZoneInputSchema.parse('etc/gmt+5')).toBe('Etc/GMT+5');
    expect(ZDefaultTimeZoneInputSchema.safeParse('UTC+3').success).toBe(false);
  });

  it('checkTimeZoneInput (API v1, all four create routes): same set, canonical spelling', () => {
    expect(checkTimeZoneInput(undefined)).toEqual({ ok: true, timezone: undefined });
    expect(checkTimeZoneInput(null)).toEqual({ ok: true, timezone: undefined });
    expect(checkTimeZoneInput('')).toEqual({ ok: true, timezone: '' });
    expect(checkTimeZoneInput(' ')).toEqual({ ok: true, timezone: '' });
    expect(checkTimeZoneInput(' America/Denver ')).toEqual({ ok: true, timezone: 'America/Denver' });
    expect(checkTimeZoneInput('UTC')).toEqual({ ok: true, timezone: 'Etc/UTC' });
    expect(checkTimeZoneInput('US/Eastern')).toEqual({ ok: true, timezone: 'America/New_York' });
    expect(checkTimeZoneInput('etc/gmt+5')).toEqual({ ok: true, timezone: 'Etc/GMT+5' });

    for (const value of STORED_JUNK) {
      expect(checkTimeZoneInput(value), value).toEqual({ ok: false });
    }
  });

  it('schedule-send trims like the document schema, refuses offsets, and returns the canonical zone', () => {
    const now = new Date('2026-03-01T00:00:00.000Z');
    const schedule = (timezone: string) =>
      resolveScheduledSendTime({ localDateTime: '2026-03-02T09:00', timezone, now });

    for (const timezone of ['+03:00', 'UTC+3', 'GMT+3', 'Not/AZone']) {
      expect(schedule(timezone), timezone).toEqual({ ok: false, error: 'INVALID_TIMEZONE' });
    }

    expect(schedule(' Europe/Paris ')).toMatchObject({ ok: true, timezone: 'Europe/Paris' });
    expect(schedule('asia/calcutta')).toMatchObject({ ok: true, timezone: 'Asia/Kolkata' });
    expect(schedule('UTC')).toMatchObject({ ok: true, timezone: 'Etc/UTC' });
    expect(schedule('Etc/GMT-14')).toMatchObject({ ok: true, timezone: 'Etc/GMT-14' });
  });
});

describe('new documents and team settings', () => {
  const settings = generateDefaultOrganisationSettings();

  it('extractDerivedDocumentMeta takes the first zone that is set, in the list spelling (pure)', () => {
    expect(
      extractDerivedDocumentMeta({ ...settings, documentTimezone: 'America/Los_Angeles' }, undefined).timezone,
    ).toBe('America/Los_Angeles');
    expect(extractDerivedDocumentMeta({ ...settings, documentTimezone: null }, undefined).timezone).toBe('Etc/UTC');
    expect(
      extractDerivedDocumentMeta(
        { ...settings, documentTimezone: 'Europe/Berlin' },
        { timezone: 'asia/calcutta', distributionMethod: DocumentDistributionMethod.EMAIL },
      ).timezone,
    ).toBe('Asia/Kolkata');
    // An empty or blank override means "not set".
    expect(
      extractDerivedDocumentMeta({ ...settings, documentTimezone: 'Europe/Berlin' }, { timezone: ' ' }).timezone,
    ).toBe('Europe/Berlin');
  });

  it('a blank team zone inherits the organisation zone, the same as null', () => {
    const organisation = { ...settings, documentTimezone: 'Europe/Berlin' };
    const team = generateDefaultTeamSettings();

    expect(extractDerivedTeamSettings(organisation, { ...team, documentTimezone: '' }).documentTimezone).toBe(
      'Europe/Berlin',
    );
    expect(extractDerivedTeamSettings(organisation, { ...team, documentTimezone: '  ' }).documentTimezone).toBe(
      'Europe/Berlin',
    );
    expect(extractDerivedTeamSettings(organisation, { ...team, documentTimezone: null }).documentTimezone).toBe(
      'Europe/Berlin',
    );
    expect(extractDerivedTeamSettings(organisation, { ...team, documentTimezone: 'Asia/Tokyo' }).documentTimezone).toBe(
      'Asia/Tokyo',
    );
  });
});

describe('direct-template links: the preview zone is the stamp zone (r4 L-1)', () => {
  const settings = generateDefaultOrganisationSettings();

  // Template zone set / not set (null, undefined, '', blank) / not valid (in the DB) x team default set / unset.
  const cases: Array<[string | null | undefined, string | null, string]> = [
    ['Asia/Kolkata', 'America/Los_Angeles', 'Asia/Kolkata'],
    ['Asia/Kolkata', null, 'Asia/Kolkata'],
    ['asia/calcutta', 'America/Los_Angeles', 'Asia/Kolkata'],
    [null, 'America/Los_Angeles', 'America/Los_Angeles'],
    [null, null, 'Etc/UTC'],
    [undefined, 'America/Los_Angeles', 'America/Los_Angeles'],
    [undefined, null, 'Etc/UTC'],
    ['', 'America/Los_Angeles', 'America/Los_Angeles'],
    ['', null, 'Etc/UTC'],
    ['   ', 'America/Los_Angeles', 'America/Los_Angeles'],
    ['PST', 'America/Los_Angeles', 'Etc/UTC'],
    ['PST', null, 'Etc/UTC'],
    ['Not/AZone', 'America/Los_Angeles', 'Etc/UTC'],
    ['BST', null, 'Etc/UTC'],
  ];

  it.each(cases)('template %j, team default %j -> %s', (templateZone, teamDefault, expected) => {
    expect(resolveDirectTemplateTimeZone(templateZone, { documentTimezone: teamDefault })).toBe(expected);
  });

  it.each(
    cases,
  )('the helper equals the old server computation for template %j, team default %j', (templateZone, teamDefault) => {
    const teamSettings = { ...settings, documentTimezone: teamDefault };
    // What createDocumentFromDirectTemplate computed before r5 (repaired template zone, then the
    // settings), with and without a documentMeta row.
    const oldServerZone = extractDerivedDocumentMeta(teamSettings, {
      timezone: templateZone === undefined ? undefined : repairStoredTimeZone(templateZone),
    }).timezone;

    expect(resolveDirectTemplateTimeZone(templateZone, teamSettings)).toBe(oldServerZone);
    expect(
      extractDerivedDocumentMeta(teamSettings, {
        ...resolveDirectTemplateStampMeta({ timezone: templateZone }, teamSettings),
      }).timezone,
    ).toBe(oldServerZone);
  });

  it('a missing documentMeta row gives the team default, as the server did with no meta', () => {
    const teamSettings = { ...settings, documentTimezone: 'America/Los_Angeles' };

    expect(resolveDirectTemplateStampMeta(null, teamSettings).timezone).toBe(
      extractDerivedDocumentMeta(teamSettings, null).timezone,
    );
    expect(resolveDirectTemplateStampMeta(undefined, teamSettings).timezone).toBe('America/Los_Angeles');
  });

  it('the date format falls through to the team default the same way', () => {
    const teamSettings = { ...settings, documentDateFormat: 'dd/MM/yyyy', documentTimezone: null };

    expect(resolveDirectTemplateStampMeta({ dateFormat: null }, teamSettings).dateFormat).toBe('dd/MM/yyyy');
    expect(resolveDirectTemplateStampMeta({ dateFormat: '' }, teamSettings).dateFormat).toBe('dd/MM/yyyy');
    expect(resolveDirectTemplateStampMeta({ dateFormat: 'yyyy-MM-dd' }, teamSettings).dateFormat).toBe('yyyy-MM-dd');
    expect(resolveDirectTemplateStampMeta(null, teamSettings).dateFormat).toBe(
      extractDerivedDocumentMeta(teamSettings, null).dateFormat,
    );
  });

  it('the preview stamp and the server stamp give the same text at the same moment', () => {
    const now = DateTime.fromISO('2026-12-15T05:10:00Z');
    const teamSettings = { ...settings, documentTimezone: 'America/Los_Angeles', documentDateFormat: 'yyyy-MM-dd' };

    for (const templateZone of [null, '', 'Asia/Kolkata', 'PST']) {
      const preview = resolveDirectTemplateStampMeta({ timezone: templateZone, dateFormat: null }, teamSettings);
      const serverMeta = extractDerivedDocumentMeta(teamSettings, {
        timezone: templateZone,
        dateFormat: null,
        ...resolveDirectTemplateStampMeta({ timezone: templateZone, dateFormat: null }, teamSettings),
      });

      expect(formatDateFieldStamp({ ...preview, now })).toBe(
        formatDateFieldStamp({ timezone: serverMeta.timezone, dateFormat: serverMeta.dateFormat, now }),
      );
    }

    // 05:10 UTC is still the previous day in Los Angeles: a template with no zone stamps that day.
    expect(formatDateFieldStamp({ ...resolveDirectTemplateStampMeta({ timezone: '' }, teamSettings), now })).toBe(
      '2026-12-14',
    );
  });
});

describe('role 3 and 4: stamping and display', () => {
  it('resolveDocumentTimeZone falls back to UTC for a missing or invalid zone', () => {
    expect(resolveDocumentTimeZone('America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(resolveDocumentTimeZone('  Asia/Tokyo ')).toBe('Asia/Tokyo');

    for (const value of [null, undefined, '', '   ', 42, ...STORED_JUNK]) {
      expect(resolveDocumentTimeZone(value), String(value)).toBe('Etc/UTC');
    }
  });

  it('describeTimeZone adds the real offset to Etc/GMT zones, also for an old lower-case row', () => {
    expect(describeTimeZone('Etc/GMT+5')).toBe('Etc/GMT+5 (UTC-5)');
    expect(describeTimeZone('Etc/GMT-14')).toBe('Etc/GMT-14 (UTC+14)');
    expect(describeTimeZone('etc/gmt+5')).toBe('Etc/GMT+5 (UTC-5)');
    expect(describeTimeZone('ETC/GMT-3')).toBe('Etc/GMT-3 (UTC+3)');
    expect(describeTimeZone('asia/calcutta')).toBe('Asia/Kolkata');

    for (const zone of ['America/New_York', 'Etc/UTC']) {
      expect(describeTimeZone(zone)).toBe(zone);
    }

    // The zero-offset GMT names are spellings of UTC in the table.
    expect(describeTimeZone('Etc/GMT')).toBe('Etc/UTC');
    expect(describeTimeZone('Etc/GMT+0')).toBe('Etc/UTC');
  });

  it('describeStoredTimeZone describes a valid stored zone and gives null otherwise', () => {
    expect(describeStoredTimeZone('etc/gmt+5')).toBe('Etc/GMT+5 (UTC-5)');
    expect(describeStoredTimeZone('America/Los_Angeles')).toBe('America/Los_Angeles');
    expect(describeStoredTimeZone('Not/AZone')).toBeNull();
    expect(describeStoredTimeZone(null)).toBeNull();
  });
});

describe('old browser: a valid zone its zone data does not know at all (L-3)', () => {
  // A valid zone (tzdata 2022g) that older browsers do not have. The server knows it.
  const RECENT_ZONE = 'America/Ciudad_Juarez';

  beforeEach(() => {
    simulateOldZoneData([RECENT_ZONE]);
  });

  it('the simulation works: this runtime now refuses the zone', () => {
    expect(() => new Intl.DateTimeFormat('en-US', { timeZone: RECENT_ZONE })).toThrow(RangeError);
    expect(IANAZone.isValidZone(RECENT_ZONE)).toBe(false);
  });

  it('validity, form value, form schema, derived meta and display keep it', () => {
    expect(validateTimeZone(RECENT_ZONE)).toBe(RECENT_ZONE);
    expect(findOfferedTimeZone(RECENT_ZONE)).toBe(RECENT_ZONE);
    expect(pickFirstSetTimeZone(RECENT_ZONE)).toBe(RECENT_ZONE);
    expect(describeTimeZone(RECENT_ZONE)).toBe(RECENT_ZONE);
    expect(toTimeZoneFormValue(RECENT_ZONE)).toBe(RECENT_ZONE);
    expect(toTimeZoneFormValue(RECENT_ZONE, 'Not/AZone')).toBe(RECENT_ZONE);
    expect(toTimeZoneFormValue('Not/AZone', 'Not/AZone')).toBe('Etc/UTC');
    expect(toTimeZoneFormValue('Not/AZone')).toBe('Etc/UTC');
    expect(toTimeZoneFormValue(null)).toBe('Etc/UTC');
    expect(toTimeZoneFormValue(' ')).toBe('Etc/UTC');
    expect(ZTimeZoneFormValueSchema.parse(RECENT_ZONE)).toBe(RECENT_ZONE);
    expect(ZTimeZoneFormValueSchema.parse('')).toBe('');

    const settings = { ...generateDefaultOrganisationSettings(), documentTimezone: RECENT_ZONE };

    expect(extractDerivedDocumentMeta(settings, undefined).timezone).toBe(RECENT_ZONE);
  });

  it('a signer zone stored by the server still prints', () => {
    const completed = { type: 'DOCUMENT_RECIPIENT_COMPLETED', data: { recipientId: 1, signerTimeZone: RECENT_ZONE } };

    expect(getSignerTimeZoneFromAuditLog(completed)).toBe(RECENT_ZONE);
    expect(describeSignerTimeZone(completed)).toBe(RECENT_ZONE);
  });

  it('toRuntimeTimeZone says this runtime cannot compute it', () => {
    expect(toRuntimeTimeZone(RECENT_ZONE)).toBeNull();
    expect(resolveRuntimeDisplayTimeZone(RECENT_ZONE)).toEqual({ zone: 'Etc/UTC', runtimeZone: 'Etc/UTC' });
  });

  it('a version-1 date field shows the stamped text unchanged, not shifted by the zone offset', () => {
    const stamped = '12/14/2026 04:51 PM';

    expect(
      convertToLocalSystemFormat({ customText: stamped, dateFormat: 'MM/dd/yyyy hh:mm a', timezone: RECENT_ZONE }),
    ).toBe(stamped);
  });

  it('a stamp preview falls back to UTC instead of printing "Invalid DateTime"', () => {
    const now = DateTime.fromISO('2026-12-14T23:51:00Z');

    expect(formatDateFieldStamp({ timezone: RECENT_ZONE, dateFormat: 'yyyy-MM-dd HH:mm', now })).toBe(
      '2026-12-14 23:51',
    );
    expect(formatScheduledSendTime(now.toJSDate(), RECENT_ZONE)).toBe('2026-12-14 23:51 UTC');
  });
});

describe('old browser: it knows the zone only by its old name (L-1, Europe/Kiev)', () => {
  const now = DateTime.fromISO('2026-12-14T23:51:00Z');

  beforeEach(() => {
    simulateOldZoneData(['Europe/Kyiv'], 'Europe/Kiev');
  });

  it('the browser zone is read as the canonical name (sent to the server)', () => {
    expect(readBrowserTimeZone()).toBe('Europe/Kyiv');
    expect(readBrowserOfferedTimeZone('Etc/UTC')).toBe('Europe/Kyiv');
  });

  it('luxon math uses the name the browser reports', () => {
    expect(IANAZone.isValidZone('Europe/Kyiv')).toBe(false);
    expect(toRuntimeTimeZone('Europe/Kyiv')).toBe('Europe/Kiev');
    expect(resolveRuntimeDisplayTimeZone('Europe/Kyiv')).toEqual({ zone: 'Europe/Kyiv', runtimeZone: 'Europe/Kiev' });
  });

  it('the "Send later" default is tomorrow 09:00 Kyiv time, not empty', () => {
    expect(getDefaultScheduledSendLocalDateTime('Europe/Kyiv', now)).toBe('2026-12-16T09:00');
  });

  it('displays convert with the real Kyiv offset', () => {
    expect(formatDateFieldStamp({ timezone: 'Europe/Kyiv', dateFormat: 'yyyy-MM-dd HH:mm', now })).toBe(
      '2026-12-15 01:51',
    );
    expect(formatScheduledSendTime(now.toJSDate(), 'Europe/Kyiv')).toMatch(/^2026-12-15 01:51 /);
  });

  it('the same results as a current browser', () => {
    const old = {
      sendLater: getDefaultScheduledSendLocalDateTime('Europe/Kyiv', now),
      stamp: formatDateFieldStamp({ timezone: 'Europe/Kyiv', dateFormat: 'yyyy-MM-dd hh:mm a', now }),
      shown: convertToLocalSystemFormat({
        customText: '12/15/2026 01:51 AM',
        dateFormat: 'MM/dd/yyyy hh:mm a',
        timezone: 'Europe/Kyiv',
      }),
    };

    Intl.DateTimeFormat = RealDateTimeFormat;
    IANAZone.resetCache();

    expect(old).toEqual({
      sendLater: getDefaultScheduledSendLocalDateTime('Europe/Kyiv', now),
      stamp: formatDateFieldStamp({ timezone: 'Europe/Kyiv', dateFormat: 'yyyy-MM-dd hh:mm a', now }),
      shown: convertToLocalSystemFormat({
        customText: '12/15/2026 01:51 AM',
        dateFormat: 'MM/dd/yyyy hh:mm a',
        timezone: 'Europe/Kyiv',
      }),
    });
  });
});

describe('upload default: the browser zone with old names mapped', () => {
  it.each([
    ['Asia/Calcutta', 'Asia/Kolkata'],
    ['Europe/Kiev', 'Europe/Kyiv'],
    ['Asia/Saigon', 'Asia/Ho_Chi_Minh'],
    ['Africa/Asmera', 'Africa/Asmara'],
    ['America/Coral_Harbour', 'America/Atikokan'],
    ['America/Los_Angeles', 'America/Los_Angeles'],
    // Names that browsers with older zone data report (L-2).
    ['America/Thunder_Bay', 'America/Toronto'],
    ['America/Nipigon', 'America/Toronto'],
    ['America/Rainy_River', 'America/Winnipeg'],
    ['America/Pangnirtung', 'America/Iqaluit'],
    ['America/Yellowknife', 'America/Edmonton'],
    ['Asia/Choibalsan', 'Asia/Ulaanbaatar'],
    ['Australia/Currie', 'Australia/Hobart'],
    ['America/Montreal', 'America/Toronto'],
    ['America/Santa_Isabel', 'America/Tijuana'],
    ['Pacific/Johnston', 'Pacific/Honolulu'],
  ])('%s gives %s', (reported, expected) => {
    simulateBrowserReportedZone(reported);

    expect(readBrowserOfferedTimeZone('Etc/UTC')).toBe(expected);
    expect(readBrowserOfferedTimeZone(undefined)).toBe(expected);
  });

  it('a zone outside the list gives the fallback', () => {
    simulateBrowserReportedZone('Etc/GMT+5');

    expect(readBrowserOfferedTimeZone('Etc/UTC')).toBe('Etc/UTC');
    expect(readBrowserOfferedTimeZone(undefined)).toBeUndefined();
  });

  it('a name that is not a tzdata name is not passed on', () => {
    simulateBrowserReportedZone('BST');

    expect(readBrowserTimeZone()).toBeUndefined();
    expect(readBrowserOfferedTimeZone('Etc/UTC')).toBe('Etc/UTC');
  });
});

describe('the server refusal is recognised by the settings form', () => {
  it('matches the shared schema message as tRPC sends it (JSON of the zod issues)', () => {
    const result = z
      .object({ data: z.object({ documentTimezone: ZDefaultTimeZoneInputSchema }) })
      .safeParse({ data: { documentTimezone: 'Not/AZone' } });

    expect(result.success).toBe(false);
    expect(isTimeZoneValidationError(new Error(result.success ? '' : result.error.message))).toBe(true);
    expect(isTimeZoneValidationError({ message: TIME_ZONE_VALIDATION_MESSAGE })).toBe(true);
  });

  it('does not match other errors', () => {
    expect(isTimeZoneValidationError(new Error('Something else'))).toBe(false);
    expect(isTimeZoneValidationError(null)).toBe(false);
    expect(isTimeZoneValidationError({ message: 42 })).toBe(false);
  });
});
