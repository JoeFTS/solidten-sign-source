import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const CONFIDENTIAL_CODE_LENGTH = 6;
export const CONFIDENTIAL_CODE_VALID_MINUTES = 10;
export const CONFIDENTIAL_CODE_MAX_ATTEMPTS = 5;
export const CONFIDENTIAL_CODE_RESEND_COOLDOWN_SECONDS = 60;
export const CONFIDENTIAL_ACCESS_GRANT_MINUTES = 30;
export const CONFIDENTIAL_LINK_DEFAULT_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export const getConfidentialLinkDays = (raw: string | undefined) => {
  const days = Number(raw);

  return Number.isInteger(days) && days > 0 ? days : CONFIDENTIAL_LINK_DEFAULT_DAYS;
};

/**
 * The end of a recipient's access to a completed confidential document: N days after the latest of
 * completion, the latest signed-copy email to that recipient (a resend renews it), and the moment
 * the option was turned on (so turning it on for an old document never closes its links at once).
 */
export const getConfidentialLinkExpiry = ({
  completedAt,
  lastCompletedEmailAt,
  turnedOnAt,
  days,
}: {
  completedAt: Date | null;
  lastCompletedEmailAt: Date | null;
  turnedOnAt: Date | null;
  days: number;
}) => {
  const starts = [completedAt, lastCompletedEmailAt, turnedOnAt].filter((date): date is Date => date !== null);

  if (starts.length === 0) {
    return null;
  }

  const start = Math.max(...starts.map((date) => date.getTime()));

  return new Date(start + days * DAY_MS);
};

export const generateConfidentialCode = () =>
  randomInt(0, 10 ** CONFIDENTIAL_CODE_LENGTH)
    .toString()
    .padStart(CONFIDENTIAL_CODE_LENGTH, '0');

/**
 * Keyed, so a copy of the table cannot be turned back into codes by trying all million values.
 * The purpose prefix keeps it apart from every other emailed code (signing 2FA, public forms).
 */
export const hashConfidentialCode = ({ key, recipientId, code }: { key: string; recipientId: number; code: string }) =>
  createHmac('sha256', key).update(`st-confidential-code|v1|${recipientId}|${code}`).digest('hex');

export const isSameHash = (a: string, b: string) => {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');

  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
};

/**
 * One cookie per recipient link, so a browser holding two links keeps both grants. The name is a
 * hash of the token: the token itself never sits in a cookie name or value.
 */
export const getConfidentialAccessCookieName = (token: string) =>
  `st_conf_${createHash('sha256').update(`st-confidential-cookie-name|${token}`).digest('hex').slice(0, 16)}`;

const signGrant = ({ key, token, expiresAtMs }: { key: string; token: string; expiresAtMs: number }) =>
  createHmac('sha256', key).update(`st-confidential-grant|v1|${token}|${expiresAtMs}`).digest('hex');

export const createConfidentialAccessCookieValue = ({
  key,
  token,
  expiresAt,
}: {
  key: string;
  token: string;
  expiresAt: Date;
}) => {
  const expiresAtMs = expiresAt.getTime();

  return `${expiresAtMs}.${signGrant({ key, token, expiresAtMs })}`;
};

/** Valid only for the token it was made for, and only until the time it carries. */
export const isConfidentialAccessCookieValid = ({
  key,
  token,
  value,
  now = Date.now(),
}: {
  key: string;
  token: string;
  value: string | undefined | null;
  now?: number;
}) => {
  const match = /^(\d{13})\.([0-9a-f]{64})$/.exec(value ?? '');

  if (!match) {
    return false;
  }

  const expiresAtMs = Number(match[1]);

  if (expiresAtMs <= now || expiresAtMs > now + CONFIDENTIAL_ACCESS_GRANT_MINUTES * 60 * 1000) {
    return false;
  }

  return isSameHash(match[2], signGrant({ key, token, expiresAtMs }));
};

/** "jane.doe@example.com" -> "ja***@ex***.com". Enough for the owner of the address to recognise it. */
export const maskEmailAddress = (email: string) => {
  const at = email.lastIndexOf('@');

  if (at <= 0) {
    return '***';
  }

  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const domainName = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';

  const keep = (part: string) => part.slice(0, part.length > 3 ? 2 : 1);

  return `${keep(local)}***@${keep(domainName)}***${tld}`;
};

export const readCookie = (cookieHeader: string | null | undefined, name: string) => {
  for (const part of (cookieHeader ?? '').split(';')) {
    const eq = part.indexOf('=');

    if (eq > 0 && part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }

  return undefined;
};
