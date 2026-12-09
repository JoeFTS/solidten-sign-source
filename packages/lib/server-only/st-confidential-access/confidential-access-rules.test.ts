import { describe, expect, it } from 'vitest';

import {
  CONFIDENTIAL_ACCESS_GRANT_MINUTES,
  createConfidentialAccessCookieValue,
  generateConfidentialCode,
  getConfidentialAccessCookieName,
  getConfidentialLinkDays,
  getConfidentialLinkExpiry,
  hashConfidentialCode,
  isConfidentialAccessCookieValid,
  isSameHash,
  maskEmailAddress,
  readCookie,
} from './confidential-access-rules';

const KEY = 'test-key-for-unit-tests-only';
const DAY = 24 * 60 * 60 * 1000;

describe('getConfidentialLinkExpiry', () => {
  const completedAt = new Date('2026-12-01T10:00:00Z');

  it('counts from completion when no signed-copy email was sent', () => {
    expect(getConfidentialLinkExpiry({ completedAt, lastCompletedEmailAt: null, turnedOnAt: null, days: 30 })).toEqual(
      new Date(completedAt.getTime() + 30 * DAY),
    );
  });

  it('counts from the latest signed-copy email, so a resend renews the link', () => {
    const resentAt = new Date('2026-12-20T08:00:00Z');

    expect(
      getConfidentialLinkExpiry({ completedAt, lastCompletedEmailAt: resentAt, turnedOnAt: null, days: 30 }),
    ).toEqual(new Date(resentAt.getTime() + 30 * DAY));
  });

  it('counts from the moment the option was turned on, when that is the latest', () => {
    const emailedAt = new Date('2026-12-01T10:05:00Z');
    const turnedOnAt = new Date('2027-03-01T09:00:00Z');

    expect(getConfidentialLinkExpiry({ completedAt, lastCompletedEmailAt: emailedAt, turnedOnAt, days: 30 })).toEqual(
      new Date(turnedOnAt.getTime() + 30 * DAY),
    );
  });

  it('keeps the later email when the option was turned on before it was sent', () => {
    const turnedOnAt = new Date('2026-11-20T10:00:00Z');
    const emailedAt = new Date('2026-12-01T10:05:00Z');

    expect(getConfidentialLinkExpiry({ completedAt, lastCompletedEmailAt: emailedAt, turnedOnAt, days: 30 })).toEqual(
      new Date(emailedAt.getTime() + 30 * DAY),
    );
  });

  it('reads the number of days from the environment, falling back to 60 for bad values', () => {
    expect(getConfidentialLinkDays('7')).toBe(7);
    expect(getConfidentialLinkDays(undefined)).toBe(60);
    expect(getConfidentialLinkDays('0')).toBe(60);
    expect(getConfidentialLinkDays('-3')).toBe(60);
    expect(getConfidentialLinkDays('2.5')).toBe(60);
    expect(getConfidentialLinkDays('abc')).toBe(60);
  });
});

describe('confidential code', () => {
  it('is six digits, including leading zeros', () => {
    for (let i = 0; i < 200; i++) {
      expect(generateConfidentialCode()).toMatch(/^\d{6}$/);
    }
  });

  it('hashes per recipient and key, so a code for one recipient does not fit another', () => {
    const hash = hashConfidentialCode({ key: KEY, recipientId: 1, code: '123456' });

    expect(isSameHash(hash, hashConfidentialCode({ key: KEY, recipientId: 1, code: '123456' }))).toBe(true);
    expect(isSameHash(hash, hashConfidentialCode({ key: KEY, recipientId: 2, code: '123456' }))).toBe(false);
    expect(isSameHash(hash, hashConfidentialCode({ key: KEY, recipientId: 1, code: '123457' }))).toBe(false);
    expect(isSameHash(hash, hashConfidentialCode({ key: 'other', recipientId: 1, code: '123456' }))).toBe(false);
    expect(isSameHash(hash, '')).toBe(false);
  });
});

describe('confidential access cookie', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const expiresAt = new Date(now + CONFIDENTIAL_ACCESS_GRANT_MINUTES * 60 * 1000);
  const value = createConfidentialAccessCookieValue({ key: KEY, token: 'token-a', expiresAt });

  it('opens the link it was made for until it ends', () => {
    expect(isConfidentialAccessCookieValid({ key: KEY, token: 'token-a', value, now })).toBe(true);
    expect(isConfidentialAccessCookieValid({ key: KEY, token: 'token-a', value, now: expiresAt.getTime() })).toBe(
      false,
    );
  });

  it('does not open another recipient link', () => {
    expect(isConfidentialAccessCookieValid({ key: KEY, token: 'token-b', value, now })).toBe(false);
    expect(getConfidentialAccessCookieName('token-a')).not.toBe(getConfidentialAccessCookieName('token-b'));
  });

  it('refuses a value the browser changed', () => {
    const [, signature] = value.split('.');
    const later = createConfidentialAccessCookieValue({ key: 'guess', token: 'token-a', expiresAt });

    expect(
      isConfidentialAccessCookieValid({ key: KEY, token: 'token-a', value: `${now + 1000}.${signature}`, now }),
    ).toBe(false);
    expect(isConfidentialAccessCookieValid({ key: KEY, token: 'token-a', value: later, now })).toBe(false);
    expect(isConfidentialAccessCookieValid({ key: KEY, token: 'token-a', value: undefined, now })).toBe(false);
  });

  it('refuses a validly signed value that claims more than 30 minutes', () => {
    const tooLong = createConfidentialAccessCookieValue({
      key: KEY,
      token: 'token-a',
      expiresAt: new Date(now + 24 * 60 * 60 * 1000),
    });

    expect(isConfidentialAccessCookieValid({ key: KEY, token: 'token-a', value: tooLong, now })).toBe(false);
  });

  it('is found in a cookie header among others', () => {
    const name = getConfidentialAccessCookieName('token-a');

    expect(readCookie(`a=1; ${name}=${value}; b=2`, name)).toBe(value);
    expect(readCookie('a=1', name)).toBeUndefined();
  });
});

describe('maskEmailAddress', () => {
  it('shows enough to recognise the address, not enough to read it', () => {
    expect(maskEmailAddress('jane.doe@example.com')).toBe('ja***@ex***.com');
    expect(maskEmailAddress('jo@ab.io')).toBe('j***@a***.io');
    expect(maskEmailAddress('broken')).toBe('***');
  });
});
