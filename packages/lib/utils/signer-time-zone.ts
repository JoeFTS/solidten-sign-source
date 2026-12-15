import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';

import { canonicalizeTimeZoneSpelling, describeTimeZone } from './time-zone';

/**
 * Solid Ten Sign: the time zone a signer's browser reported when they finished signing.
 *
 * The signing page sends `readBrowserTimeZone()` (the browser's zone in the app's spelling). The
 * server keeps it only when it is a real IANA zone (`validateTimeZone`) and stores the canonical
 * spelling; anything else is dropped, never refused, so a browser that reports junk (or nothing, as
 * the API and older pages do) can still complete.
 */
export { readBrowserTimeZone } from './time-zone';

/**
 * The signer's reported zone on a recipient's completed entry, or `null` (older documents, API).
 * Takes a loose shape so the certificate (which reads raw audit rows) can use it.
 *
 * The server checked the zone before it stored it, so reading needs no runtime check. Only the
 * spelling is applied (pure, the same in every browser), so entries stored before the spelling was
 * canonical ("asia/calcutta") print as "Asia/Kolkata". Text that cannot be a zone name prints nothing.
 */
export const getSignerTimeZoneFromAuditLog = (auditLog: { type: string; data: unknown } | null | undefined) => {
  if (!auditLog || auditLog.type !== 'DOCUMENT_RECIPIENT_COMPLETED') {
    return null;
  }

  if (typeof auditLog.data !== 'object' || auditLog.data === null || !('signerTimeZone' in auditLog.data)) {
    return null;
  }

  return canonicalizeTimeZoneSpelling(auditLog.data.signerTimeZone);
};

/** The signer's zone as printed: canonical spelling, with the real offset for Etc/GMT zones. */
export const describeSignerTimeZone = (auditLog: { type: string; data: unknown }) => {
  const zone = getSignerTimeZoneFromAuditLog(auditLog);

  return zone ? describeTimeZone(zone) : null;
};

/**
 * Text added to a completed entry's audit description when the signer's browser reported a zone.
 * Empty for every other entry and for older entries.
 */
export const formatSignerTimeZoneSuffix = (i18n: I18n, auditLog: { type: string; data: unknown }) => {
  const zone = describeSignerTimeZone(auditLog);

  if (!zone) {
    return '';
  }

  return i18n._(msg` (device time zone ${zone}, reported by browser)`);
};

export type KeepTogetherMeasure = {
  /** Width of the last line when `text` is laid out in the box (the box wraps long text). */
  lastLineWidth: (text: string) => number;
  /** Width of `text` on one line. */
  textWidth: (text: string) => number;
  /** Width of the box. */
  maxWidth: number;
};

/**
 * Keeps `keep` on one line inside `text` by layout, not by changing characters. The PDF wraps text
 * after a hyphen, which split "Etc/GMT-14" or "America/Port-au-Prince". When `keep` would not fit
 * after the text before it, a line break goes in before `keep`, so `keep` starts a new line, where
 * it always fits. The characters stay ASCII, so a text search for the zone name finds it.
 */
export const breakBeforeToKeepTogether = (text: string, keep: string, measure: KeepTogetherMeasure): string => {
  if (keep === '') {
    return text;
  }

  const index = text.indexOf(keep);

  if (index <= 0) {
    return text;
  }

  const before = text.slice(0, index);

  if (before.endsWith('\n')) {
    return text;
  }

  // Punctuation right after `keep` ("(UTC+14),") belongs to the same word, so it is measured too.
  const after = text.slice(index + keep.length);
  const attached = /^[^\s]*/.exec(after)?.[0] ?? '';

  if (measure.lastLineWidth(before) + measure.textWidth(`${keep}${attached}`) <= measure.maxWidth) {
    return text;
  }

  return `${before.trimEnd()}\n${text.slice(index)}`;
};
