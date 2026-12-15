import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';

import { canonicalizeTimeZone, describeTimeZone } from './solidten-time';

/**
 * Solid Ten Sign: the time zone a signer's browser reported when they finished signing.
 *
 * The signing page sends `Intl.DateTimeFormat().resolvedOptions().timeZone`. The server keeps it
 * only when it is a real IANA zone name; anything else is dropped, never refused, so a browser
 * that reports junk (or nothing, as the API and older pages do) can still complete.
 */
export const readBrowserTimeZone = (): string | undefined => {
  try {
    return canonicalizeTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? undefined;
  } catch {
    return undefined;
  }
};

/**
 * The signer's reported zone on a recipient's completed entry, or `null` (older documents, API).
 * Takes a loose shape so the certificate (which reads raw audit rows) can use it. The zone is
 * returned in its canonical spelling, also for entries stored before it was canonicalised.
 */
export const getSignerTimeZoneFromAuditLog = (auditLog: { type: string; data: unknown } | null | undefined) => {
  if (!auditLog || auditLog.type !== 'DOCUMENT_RECIPIENT_COMPLETED') {
    return null;
  }

  if (typeof auditLog.data !== 'object' || auditLog.data === null || !('signerTimeZone' in auditLog.data)) {
    return null;
  }

  return canonicalizeTimeZone(auditLog.data.signerTimeZone);
};

/**
 * Text added to a completed entry's audit description when the signer's browser reported a zone.
 * Empty for every other entry and for older entries.
 */
export const formatSignerTimeZoneSuffix = (i18n: I18n, auditLog: { type: string; data: unknown }) => {
  const storedZone = getSignerTimeZoneFromAuditLog(auditLog);

  if (!storedZone) {
    return '';
  }

  const zone = describeTimeZone(storedZone);

  return i18n._(msg` (device time zone ${zone}, reported by browser)`);
};
