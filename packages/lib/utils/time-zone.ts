import { IANAZone } from 'luxon';
import { z } from 'zod';

import { CANONICAL_TIME_ZONE_NAMES, TIME_ZONE_ALIASES } from '../constants/time-zone-data';
import { DEFAULT_DOCUMENT_TIME_ZONE, TIME_ZONES } from '../constants/time-zones';

/**
 * Solid Ten Sign: the one time zone model. Every place that reads, writes, checks or shows a zone
 * goes through this file.
 *
 * The source of truth is the bundled zone table `constants/time-zone-data.ts`, generated from tzdata
 * (see `generate-time-zone-data.mjs`). Server and browser use the same table, so a zone is valid,
 * or not, in the same way everywhere. No validity decision asks the runtime (`Intl`, ICU): the
 * server's ICU accepts names that are not tzdata names ("BST" gives Asia/Dhaka), and a browser's
 * ICU can be older than the server's.
 *
 * Roles
 * 1. Validity and spelling (`validateTimeZone`, `isValidTimeZone`, the input schemas): table only.
 *    Trim, match the table in any letter case, map an old name (tzdata link) to its canonical name.
 * 2. Repair (`repairStoredTimeZone`, `resolveFirstSetTimeZone`, ...): a stored value that is not
 *    valid becomes Etc/UTC, the zone its stamps already used.
 * 3. Computing times (`toRuntimeTimeZone`): the name this runtime can do luxon math with for a
 *    canonical zone. On the server that is the canonical name itself (a unit test proves that every
 *    table zone works in the server's Node). An older browser may know the zone only by an old name
 *    ("Europe/Kiev" for "Europe/Kyiv"), or not at all; then display code shows the stamped text
 *    as it is, or uses UTC for a preview.
 * 4. Display (`describeTimeZone`): the canonical spelling, plus the real offset for Etc/GMT zones.
 *
 * Rules
 * - Write: every write path stores `validateTimeZone(value)` (the canonical name), or `''` / null
 *   for "not set". A zone that is not valid is refused (API) or repaired to Etc/UTC (a copy of an
 *   older stored value).
 * - Not set: null, undefined, '' and blanks all mean "not set" (team: inherit; document: default).
 * - Read: a stored zone that is not valid stamps in Etc/UTC, and forms show Etc/UTC for it.
 */

export const TIME_ZONE_NAME_MAX_LENGTH = 64;

/** Characters an IANA zone name can hold. It must start with a letter, so "+03:00" is refused. */
const IANA_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+\-/]*$/;

const OFFERED_ZONES = new Set<string>(TIME_ZONES);

/** Lower-case name -> canonical name, for canonical names and aliases. */
const TABLE_BY_LOWER_CASE = new Map<string, string>([
  ...CANONICAL_TIME_ZONE_NAMES.map((zone): [string, string] => [zone.toLowerCase(), zone]),
  ...Object.entries(TIME_ZONE_ALIASES).map(([from, to]): [string, string] => [from.toLowerCase(), to]),
]);

/** Canonical name -> the old names (aliases) that map to it. */
const ALIASES_BY_CANONICAL = new Map<string, string[]>();

for (const [from, to] of Object.entries(TIME_ZONE_ALIASES)) {
  ALIASES_BY_CANONICAL.set(to, [...(ALIASES_BY_CANONICAL.get(to) ?? []), from]);
}

/** Trimmed text when it can be a zone name (characters and length), else `null`. */
const toWellFormedZoneName = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }

  const zone = value.trim();

  if (zone.length === 0 || zone.length > TIME_ZONE_NAME_MAX_LENGTH || !IANA_ZONE_PATTERN.test(zone)) {
    return null;
  }

  return zone;
};

/**
 * Role 1 (table only, the same answer on the server and in every browser). The canonical name of a
 * zone, or `null` when it is not a valid zone.
 * - A table name in any letter case gets the table spelling ("america/new_york", "etc/gmt+5").
 * - An old name gets its current name ("Asia/Calcutta" gives "Asia/Kolkata", "US/Eastern" gives
 *   "America/New_York", "UTC" and "GMT" give "Etc/UTC").
 * - Names that are not tzdata names are refused, also when a runtime's ICU knows them ("BST", "IST",
 *   "SystemV/EST5").
 */
export const validateTimeZone = (value: unknown): string | null => {
  const zone = toWellFormedZoneName(value);

  if (zone === null) {
    return null;
  }

  return TABLE_BY_LOWER_CASE.get(zone.toLowerCase()) ?? null;
};

/** Role 1 (table only). True when the value is a valid zone name. */
export const isValidTimeZone = (value: unknown): boolean => validateTimeZone(value) !== null;

/**
 * Role 4 (display only). The canonical name of a valid zone; any other well-formed name trimmed and
 * unchanged (a value recorded earlier is shown as it was recorded); `null` for text that cannot be a
 * zone name. Never use it to decide validity.
 */
export const canonicalizeTimeZoneSpelling = (value: unknown): string | null =>
  validateTimeZone(value) ?? toWellFormedZoneName(value);

/** Role 1 (table only). The offered zone (the app's list, TIME_ZONES) for a value, or `null`. */
export const findOfferedTimeZone = (value: unknown): string | null => {
  const zone = validateTimeZone(value);

  return zone !== null && OFFERED_ZONES.has(zone) ? zone : null;
};

/** The zone id this runtime reports for itself, unchanged, or `undefined`. */
const readRuntimeReportedTimeZone = (): string | undefined => {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

    return typeof zone === 'string' && zone !== '' ? zone : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Role 1. The zone this browser reports, mapped through the table to its canonical name, or
 * `undefined` when the browser reports nothing or a name that is not valid. Browsers report old names
 * ("Asia/Calcutta", "Europe/Kiev", and on older zone data "America/Thunder_Bay"); the table maps each.
 * This is the value to send to the server. For luxon math in this browser use `toRuntimeTimeZone`.
 */
export const readBrowserTimeZone = (): string | undefined =>
  validateTimeZone(readRuntimeReportedTimeZone()) ?? undefined;

/**
 * Role 1. The default zone for a new upload: the browser's zone when it is in the app's list (old
 * names mapped first), else `fallback`.
 */
export const readBrowserOfferedTimeZone = <T extends string | undefined>(fallback: T): string | T =>
  findOfferedTimeZone(readBrowserTimeZone()) ?? fallback;

/** Asks this runtime's zone data. Only `toRuntimeTimeZone` calls it; it never decides validity. */
const isKnownToRuntime = (zone: string) => {
  try {
    return IANAZone.isValidZone(zone);
  } catch {
    return false;
  }
};

/**
 * Role 3. A name this runtime can compute times with for a valid zone, or `null`.
 * - The canonical name when this runtime knows it (always on the server; a unit test checks every
 *   table zone in the server's Node).
 * - Else an old name of the same zone that this runtime knows, preferring the id the runtime
 *   reports for itself: a browser with zone data older than tzdata 2022b computes "Europe/Kyiv" as
 *   "Europe/Kiev". tzdata links an old name to a zone only when both have kept the same clock
 *   rules since 1970, so the times are the same.
 * - `null` when the value is not valid, or when this runtime knows no name for the zone (a zone
 *   newer than its data, such as America/Ciudad_Juarez on data older than 2022g).
 */
export const toRuntimeTimeZone = (value: unknown): string | null => {
  const zone = validateTimeZone(value);

  if (zone === null) {
    return null;
  }

  if (isKnownToRuntime(zone)) {
    return zone;
  }

  const oldNames = ALIASES_BY_CANONICAL.get(zone) ?? [];

  const reported = readRuntimeReportedTimeZone();

  const candidates = reported !== undefined && oldNames.includes(reported) ? [reported, ...oldNames] : oldNames;

  return candidates.find((name) => isKnownToRuntime(name)) ?? null;
};

/**
 * Role 3. The zone a time is shown in by this runtime, as `{ zone, runtimeZone }`: the canonical
 * name (for labels) and the name to give luxon. When this runtime cannot compute the zone (or it is
 * not valid), both are Etc/UTC, so the label names the zone the time was really shown in.
 */
export const resolveRuntimeDisplayTimeZone = (value: unknown): { zone: string; runtimeZone: string } => {
  const zone = resolveDocumentTimeZone(value);
  const runtimeZone = toRuntimeTimeZone(zone);

  return runtimeZone === null
    ? { zone: DEFAULT_DOCUMENT_TIME_ZONE, runtimeZone: DEFAULT_DOCUMENT_TIME_ZONE }
    : { zone, runtimeZone };
};

/** True for null, undefined, and a string that is empty after trimming: the zone is "not set". */
export const isTimeZoneNotSet = (value: unknown): boolean =>
  value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

/**
 * Role 2 (table only). A stored zone made safe to show in a form and to copy or save again:
 * - not set (null/undefined) stays as it is; a blank string becomes `''`;
 * - a valid zone gets its canonical spelling;
 * - a zone that is not valid becomes the default (Etc/UTC), the zone its stamps already used.
 */
export function repairStoredTimeZone(value: string): string;
export function repairStoredTimeZone(value: string | null): string | null;
export function repairStoredTimeZone(value: string | null | undefined): string | null | undefined;
export function repairStoredTimeZone(value: string | null | undefined): string | null | undefined {
  if (value === null || value === undefined) {
    return value;
  }

  if (value.trim() === '') {
    return '';
  }

  return validateTimeZone(value) ?? DEFAULT_DOCUMENT_TIME_ZONE;
}

/**
 * Role 2 (table only, also in browser forms). The value a zone field shows for a stored document or
 * template zone: its canonical name, or the default (Etc/UTC, the zone its stamps use) when it is
 * not set or not valid. `invalidStored` is what the server found not valid when the page loaded
 * (`findInvalidStoredTimeZone`); the table gives the same answer, so it is kept only as a second
 * check. The browser never asks its own zone data, so a valid zone it does not know is kept.
 */
export const toTimeZoneFormValue = (stored: string | null | undefined, invalidStored?: string | null): string => {
  if (stored === null || stored === undefined || isTimeZoneNotSet(stored)) {
    return DEFAULT_DOCUMENT_TIME_ZONE;
  }

  if (invalidStored !== null && invalidStored !== undefined && stored === invalidStored) {
    return DEFAULT_DOCUMENT_TIME_ZONE;
  }

  return validateTimeZone(stored) ?? DEFAULT_DOCUMENT_TIME_ZONE;
};

/**
 * Role 2 (table only). A stored organisation or team default zone as a form value. Not set (null or
 * blank) is `null` ("Local timezone" on an organisation, "Inherit" on a team); otherwise as
 * `repairStoredTimeZone`.
 */
export const repairStoredDefaultTimeZone = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined || isTimeZoneNotSet(value)) {
    return null;
  }

  return repairStoredTimeZone(value);
};

/**
 * Role 2 (table only). The stored value when it is set and not valid (cut to a safe length for display),
 * else `null`. Pages use it for the note "the saved time zone ... is not valid".
 */
export const findInvalidStoredTimeZone = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined || isTimeZoneNotSet(value) || isValidTimeZone(value)) {
    return null;
  }

  return value.length > TIME_ZONE_NAME_MAX_LENGTH ? `${value.slice(0, TIME_ZONE_NAME_MAX_LENGTH)}…` : value;
};

/**
 * Role 2 (table only). The zone for a new document: the first candidate that is set, repaired. An
 * invalid candidate that is set (an older default or template zone) gives the default (UTC), which
 * is the zone its stamps used; it does not fall through to the next candidate.
 */
export const resolveFirstSetTimeZone = (...candidates: unknown[]): string => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && !isTimeZoneNotSet(candidate)) {
      return repairStoredTimeZone(candidate);
    }
  }

  return DEFAULT_DOCUMENT_TIME_ZONE;
};

/**
 * Role 2 (table only). The same as `resolveFirstSetTimeZone`, for code that also runs in the browser
 * (`extractDerivedDocumentMeta`). The table gives the same answer there as on the server.
 */
export const pickFirstSetTimeZone = (...candidates: unknown[]): string => resolveFirstSetTimeZone(...candidates);

/**
 * Role 2 (table only). The zone a document made from a direct-template link is stamped in: the
 * template zone when it is set (repaired: one that is not valid gives Etc/UTC), else the merged
 * team/organisation default zone, else Etc/UTC. The server stamps the document with it
 * (`createDocumentFromDirectTemplate`), and the direct-link pages get the same value for their date
 * preview and tooltip, so the preview and the signed document cannot disagree.
 */
export const resolveDirectTemplateTimeZone = (
  templateZone: string | null | undefined,
  settings: { documentTimezone?: string | null },
): string => resolveFirstSetTimeZone(repairStoredTimeZone(templateZone), settings.documentTimezone);

/**
 * Role 2 (table only). The zone a document's times are stamped in: the canonical zone, or Etc/UTC
 * when it is not set or not valid. A stored zone that is not valid must never print
 * "Invalid DateTime" into a signed document. To compute times with it, pass the result through
 * `toRuntimeTimeZone` (the server can always use it as it is).
 */
export function resolveDocumentTimeZone(value: unknown): string {
  return validateTimeZone(value) ?? DEFAULT_DOCUMENT_TIME_ZONE;
}

const ETC_GMT_ZONE_PATTERN = /^Etc\/GMT([+-])(\d{1,2})$/;

/**
 * Role 4 (display). A zone name for people, in its canonical spelling. "Etc/GMT+5" means UTC-5 (the POSIX
 * sign is inverted), so these zones get the real offset added: "Etc/GMT+5 (UTC-5)". The spelling is
 * applied first, so an old row stored as "etc/gmt+5" prints the same.
 */
export const describeTimeZone = (zone: string): string => {
  const spelled = canonicalizeTimeZoneSpelling(zone) ?? zone;

  const match = ETC_GMT_ZONE_PATTERN.exec(spelled);

  if (!match || match[2] === '0') {
    return spelled;
  }

  const offsetSign = match[1] === '+' ? '-' : '+';

  return `${spelled} (UTC${offsetSign}${match[2]})`;
};

/**
 * Role 1 + 4 (table only). A stored document zone for display: the described canonical zone, or `null`
 * when it is not set or not valid (the page then prints "Not set (UTC used)").
 */
export const describeStoredTimeZone = (value: unknown): string | null => {
  const zone = validateTimeZone(value);

  return zone ? describeTimeZone(zone) : null;
};

/** The message a zone that is not valid gets from the shared schema (API, tRPC and forms). */
export const TIME_ZONE_VALIDATION_MESSAGE =
  'Must be a valid IANA time zone name, for example Etc/UTC or America/Los_Angeles';

/** The message an API v1 request with a zone that is not valid gets (HTTP 400). */
export const API_V1_INVALID_TIME_ZONE_MESSAGE =
  'Invalid timezone. Please provide a valid IANA time zone name, for example Etc/UTC or America/Los_Angeles';

/**
 * Role 1 (table only). The input schema for a zone on every tRPC, API v2 and embedding write path. It
 * trims; `''` (also a blank value) means "not set"; a real zone is returned in its canonical
 * spelling ("etc/gmt+5" is stored as "Etc/GMT+5"); anything else is refused with
 * `TIME_ZONE_VALIDATION_MESSAGE`.
 */
export const ZTimeZoneInputSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (value === '') {
      return '';
    }

    const zone = validateTimeZone(value);

    if (zone === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: TIME_ZONE_VALIDATION_MESSAGE });

      return z.NEVER;
    }

    return zone;
  });

/**
 * Role 1 (table only). The input schema for an organisation or team default zone. As
 * `ZTimeZoneInputSchema`, but "not set" is stored as null: undefined leaves the setting unchanged,
 * and null, '' or a blank value mean "Local timezone" (organisation) or "Inherit" (team).
 */
export const ZDefaultTimeZoneInputSchema = ZTimeZoneInputSchema.nullish().transform((value) =>
  value === '' ? null : value,
);

/**
 * Browser form schema for a zone field. The same table check as the server (`validateTimeZone`), so
 * a browser with older zone data accepts every zone the server accepts. It gives the canonical name.
 */
export const ZTimeZoneFormValueSchema = z
  .string()
  .trim()
  .refine((value) => value === '' || validateTimeZone(value) !== null, {
    message: TIME_ZONE_VALIDATION_MESSAGE,
  })
  .transform((value) => (value === '' ? '' : (validateTimeZone(value) ?? value)));

export type CheckedTimeZoneInput = { ok: true; timezone: string | undefined } | { ok: false };

/**
 * Role 1 (table only). Checks an optional zone from a request whose schema has no zone check (API v1).
 * Omitted stays omitted, a blank value becomes `''` ("not set"), a valid zone gets its canonical
 * spelling, and anything else is refused. Any table zone is accepted (also Etc/GMT+5 and old names),
 * not only the app's list.
 */
export const checkTimeZoneInput = (value: string | null | undefined): CheckedTimeZoneInput => {
  if (value === null || value === undefined) {
    return { ok: true, timezone: undefined };
  }

  if (value.trim() === '') {
    return { ok: true, timezone: '' };
  }

  const zone = validateTimeZone(value);

  return zone ? { ok: true, timezone: zone } : { ok: false };
};

/**
 * True when an error from the API or tRPC is the zone check of the shared schema, so a form can
 * show it on the zone field instead of a generic error.
 */
export const isTimeZoneValidationError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null || !('message' in error)) {
    return false;
  }

  const { message } = error;

  return typeof message === 'string' && message.includes(TIME_ZONE_VALIDATION_MESSAGE);
};
