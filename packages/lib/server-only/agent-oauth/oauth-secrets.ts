import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { hashString } from '../auth/hash';

/**
 * Solid Ten Sign: the secrets of the browser sign-in for agents.
 *
 * Every secret (code, access token, refresh token, client secret) is 256 random bits and only
 * its SHA-512 hash is stored. There is no signed token (no JWT) and so no signing key: nothing
 * here depends on a public-key signature that a quantum computer could forge.
 */
export const generateOAuthSecret = (prefix: string) => {
  const value = `${prefix}${randomBytes(32).toString('base64url')}`;

  return { value, hash: hashOAuthSecret(value) };
};

export const hashOAuthSecret = (value: string) => hashString(value);

export const generateOAuthClientId = (prefix: string) => `${prefix}${randomBytes(16).toString('base64url')}`;

export const safeEqual = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  return left.length === right.length && timingSafeEqual(left, right);
};

/** A PKCE challenge made with S256: 43 base64url characters (a SHA-256 hash). */
export const isValidCodeChallenge = (value: string | null | undefined): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

/** RFC 7636: the verifier is 43 to 128 unreserved characters and hashes to the challenge. */
export const verifyPkceS256 = (verifier: string | null | undefined, challenge: string): boolean => {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
    return false;
  }

  return safeEqual(createHash('sha256').update(verifier).digest('base64url'), challenge);
};
