import { DateTime, IANAZone } from 'luxon';

import { DEFAULT_DOCUMENT_TIME_ZONE, TIME_ZONES } from '../constants/time-zones';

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

/** Characters an IANA zone name can hold. Anything else is refused before luxon sees it. */
const IANA_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+\-/]*$/;

export const TIME_ZONE_NAME_MAX_LENGTH = 64;

/**
 * A real IANA zone name, or `null`. Used for every zone string that reaches a PDF or the database,
 * including the one a signer's browser reports, so it is strict on purpose.
 */
export const sanitizeTimeZone = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }

  const zone = value.trim();

  if (zone.length === 0 || zone.length > TIME_ZONE_NAME_MAX_LENGTH || !IANA_ZONE_PATTERN.test(zone)) {
    return null;
  }

  if (!IANAZone.isValidZone(zone)) {
    return null;
  }

  return zone;
};

/**
 * The zone a date field is stamped in: the document zone when it is a real IANA zone, otherwise
 * the default (UTC). A stored zone that is not valid (older rows, or a value an API caller set
 * before the zone was validated) must never print "Invalid DateTime" into a signed document.
 */
export const resolveDocumentTimeZone = (value: unknown): string =>
  sanitizeTimeZone(value) ?? DEFAULT_DOCUMENT_TIME_ZONE;

const OFFERED_ZONES_BY_LOWER_CASE = new Map(TIME_ZONES.map((zone) => [zone.toLowerCase(), zone]));

const findOfferedZone = (zone: string) => OFFERED_ZONES_BY_LOWER_CASE.get(zone.toLowerCase()) ?? null;

/**
 * A valid zone in a clean spelling, or `null`. Used for the zone a signer's browser reports,
 * before it is stored and before it is printed.
 *
 * - A zone from the app's own list (current IANA names) is returned in that spelling, whatever its
 *   case: "america/new_york" becomes "America/New_York".
 * - An old link name that the runtime maps to a listed zone gets that zone: "US/Eastern" becomes
 *   "America/New_York".
 * - Any other valid zone keeps its name, with the runtime's case when only the case differs.
 *
 * The runtime's own canonical id is not used as is: Node and browsers can return older CLDR names
 * ("Asia/Calcutta" for "Asia/Kolkata"), which would make a correct name worse.
 */
export const canonicalizeTimeZone = (value: unknown): string | null => {
  const zone = sanitizeTimeZone(value);

  if (!zone) {
    return null;
  }

  const offered = findOfferedZone(zone);

  if (offered) {
    return offered;
  }

  let resolved: string | null = null;

  try {
    resolved = sanitizeTimeZone(new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone);
  } catch {
    resolved = null;
  }

  if (!resolved) {
    return zone;
  }

  const offeredResolved = findOfferedZone(resolved);

  if (offeredResolved) {
    return offeredResolved;
  }

  return resolved.toLowerCase() === zone.toLowerCase() ? resolved : zone;
};

const ETC_GMT_ZONE_PATTERN = /^Etc\/GMT([+-])(\d{1,2})$/;

/**
 * A zone name for people. "Etc/GMT+5" means UTC-5 (the POSIX sign is inverted), so these zones
 * get the real offset added: "Etc/GMT+5 (UTC-5)". Every other zone is returned unchanged.
 */
export const describeTimeZone = (zone: string): string => {
  const match = ETC_GMT_ZONE_PATTERN.exec(zone);

  if (!match || match[2] === '0') {
    return zone;
  }

  const offsetSign = match[1] === '+' ? '-' : '+';

  return `${zone} (UTC${offsetSign}${match[2]})`;
};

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

  const zone = sanitizeTimeZone(timeZone);

  if (!zone || isUtcZone(zone)) {
    return utc.toFormat(formats.utcOnly);
  }

  const local = utc.setZone(zone);

  if (!local.isValid) {
    return utc.toFormat(formats.utcOnly);
  }

  const sameDay = local.toISODate() === utc.toISODate();

  const separator = utcOnNewLine ? '\n' : ' ';

  return `${local.toFormat(formats.zoned)}${separator}(${utc.toFormat(sameDay ? formats.utcTime : formats.utcDateTime)})`;
};
