import { DateTime } from 'luxon';

import { toRuntimeTimeZone, validateTimeZone } from './time-zone';

// The zone helpers live in ./time-zone (one model for reading, writing, checking and showing a
// zone). They are re-exported here for older imports.
export {
  API_V1_INVALID_TIME_ZONE_MESSAGE,
  canonicalizeTimeZoneSpelling,
  checkTimeZoneInput,
  describeStoredTimeZone,
  describeTimeZone,
  isTimeZoneValidationError,
  repairStoredTimeZone,
  resolveDocumentTimeZone,
  resolveFirstSetTimeZone,
  TIME_ZONE_NAME_MAX_LENGTH,
  TIME_ZONE_VALIDATION_MESSAGE,
  validateTimeZone,
} from './time-zone';

/**
 * Solid Ten Sign: time stamps on the signing certificate and the audit-log PDF.
 *
 * A stamp shows the document's time zone with its abbreviation, then the same instant in UTC:
 *   "2026-12-14 03:51:22 PM PST (23:51:22 UTC)"
 * When the UTC date is a different day, the UTC part carries the full date:
 *   "2026-12-14 05:10:00 PM PST (2026-12-15 01:10:00 UTC)"
 * A document without a (valid) zone, or with a UTC zone, gets UTC only, labelled:
 *   "2026-12-14 11:51:22 PM UTC"
 */

// Fixed locale so the zone abbreviation is stable ("PST", not "GMT-8", "UTC" not "TUC").
const STAMP_LOCALE = 'en-US';

const UTC_ZONE_NAMES = new Set([
  'utc',
  'etc/utc',
  'etc/uct',
  'uct',
  'etc/universal',
  'universal',
  'etc/zulu',
  'zulu',
  'gmt',
  'etc/gmt',
  'etc/gmt0',
  'etc/gmt+0',
  'etc/gmt-0',
  'gmt0',
  'gmt+0',
  'gmt-0',
  'etc/greenwich',
  'greenwich',
]);

const isUtcZone = (zone: string) => UTC_ZONE_NAMES.has(zone.toLowerCase());

type StampStyle = 'long' | 'short';

const STYLE_FORMATS: Record<StampStyle, { zoned: string; utcTime: string; utcDateTime: string; utcOnly: string }> = {
  // Certificate and audit-log overview card.
  long: {
    zoned: 'yyyy-MM-dd hh:mm:ss a ZZZZ',
    utcTime: "HH:mm:ss 'UTC'",
    utcDateTime: "yyyy-MM-dd HH:mm:ss 'UTC'",
    utcOnly: "yyyy-MM-dd hh:mm:ss a 'UTC'",
  },
  // Audit-log rows.
  short: {
    zoned: 'M/d/yyyy, h:mm a ZZZZ',
    utcTime: "HH:mm 'UTC'",
    utcDateTime: "M/d/yyyy HH:mm 'UTC'",
    utcOnly: "M/d/yyyy, h:mm a 'UTC'",
  },
};

export type FormatStampOptions = {
  /** The document time zone (`DocumentMeta.timezone`). Missing or invalid means UTC only. */
  timeZone?: string | null;
  style?: StampStyle;
  /** Put the UTC part on its own line (narrow certificate column). */
  utcOnNewLine?: boolean;
};

export const formatStampWithZone = (
  date: Date,
  { timeZone, style = 'long', utcOnNewLine = false }: FormatStampOptions = {},
): string => {
  const formats = STYLE_FORMATS[style];

  const utc = DateTime.fromJSDate(date, { zone: 'utc' }).setLocale(STAMP_LOCALE);

  if (!utc.isValid) {
    return '';
  }

  const zone = validateTimeZone(timeZone);

  if (!zone || isUtcZone(zone)) {
    return utc.toFormat(formats.utcOnly);
  }

  const runtimeZone = toRuntimeTimeZone(zone);

  const local = runtimeZone === null ? null : utc.setZone(runtimeZone);

  if (local === null || !local.isValid) {
    return utc.toFormat(formats.utcOnly);
  }

  const sameDay = local.toISODate() === utc.toISODate();

  const separator = utcOnNewLine ? '\n' : ' ';

  return `${local.toFormat(formats.zoned)}${separator}(${utc.toFormat(sameDay ? formats.utcTime : formats.utcDateTime)})`;
};
