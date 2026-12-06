import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AppError, AppErrorCode } from '../../errors/app-error';
import {
  assertNotHeldForTwoFactorSetup,
  assertTwoFactorDisableAllowed,
  isHeldForTwoFactorSetup,
  isTwoFactorSetupPath,
  TWO_FACTOR_DISABLE_NOT_ALLOWED_CODE,
} from './staff-two-factor-requirement';

const FLAG = 'NEXT_PRIVATE_ST_REQUIRE_STAFF_2FA';

const enrolled = { twoFactorEnabled: true };
const notEnrolled = { twoFactorEnabled: false };

const catchError = (fn: () => void) => {
  try {
    fn();
  } catch (err) {
    return err;
  }

  return null;
};

describe('staff two factor requirement', () => {
  const original = process.env[FLAG];

  afterEach(() => {
    if (original === undefined) {
      delete process.env[FLAG];
    } else {
      process.env[FLAG] = original;
    }
  });

  it('holds nobody unless the switch is exactly "true"', () => {
    for (const value of [undefined, '', 'TRUE', 'True', '1', 'yes', ' true', 'true ']) {
      if (value === undefined) {
        delete process.env[FLAG];
      } else {
        process.env[FLAG] = value;
      }

      expect(isHeldForTwoFactorSetup(notEnrolled), `value ${JSON.stringify(value)}`).toBe(false);
      expect(catchError(() => assertNotHeldForTwoFactorSetup(notEnrolled))).toBeNull();
      expect(catchError(() => assertTwoFactorDisableAllowed())).toBeNull();
    }
  });

  describe('with the switch on', () => {
    beforeEach(() => {
      process.env[FLAG] = 'true';
    });

    it('holds a signed-in user without TOTP, and only that user', () => {
      expect(isHeldForTwoFactorSetup(notEnrolled)).toBe(true);
      expect(isHeldForTwoFactorSetup(enrolled)).toBe(false);
      expect(isHeldForTwoFactorSetup(null)).toBe(false);
      expect(isHeldForTwoFactorSetup(undefined)).toBe(false);
    });

    it('refuses a held user with TWO_FACTOR_SETUP_REQUIRED and HTTP 403', () => {
      const error = AppError.parseError(catchError(() => assertNotHeldForTwoFactorSetup(notEnrolled)));

      expect(error.code).toBe(AppErrorCode.TWO_FACTOR_SETUP_REQUIRED);
      expect(error.statusCode).toBe(403);
      expect(catchError(() => assertNotHeldForTwoFactorSetup(enrolled))).toBeNull();
    });

    it('refuses turning the second factor off', () => {
      const error = AppError.parseError(catchError(() => assertTwoFactorDisableAllowed()));

      expect(error.code).toBe(TWO_FACTOR_DISABLE_NOT_ALLOWED_CODE);
      expect(error.statusCode).toBe(403);
    });
  });

  describe('setup page path', () => {
    it('accepts the security index page and its data request', () => {
      expect(isTwoFactorSetupPath('/settings/security')).toBe(true);
      expect(isTwoFactorSetupPath('/settings/security/')).toBe(true);
      expect(isTwoFactorSetupPath('/settings/security.data')).toBe(true);
      expect(isTwoFactorSetupPath('/sign/settings/security', '/sign')).toBe(true);
      expect(isTwoFactorSetupPath('/sign/settings/security.data', '/sign')).toBe(true);
    });

    it('refuses every other page, the security sub-pages included', () => {
      for (const path of [
        '/',
        '/dashboard',
        '/settings',
        '/settings/profile',
        '/settings/security/passkeys',
        '/settings/security/sessions',
        '/settings/security/activity',
        '/settings/security/linked-accounts',
        '/settings/security/passkeys.data',
        '/settings/securityx',
        '/Settings/Security',
        '/admin/settings/security',
        '/t/team/settings/security',
        '/sign/settings/security/passkeys',
      ]) {
        expect(isTwoFactorSetupPath(path, '/sign'), path).toBe(false);
      }
    });
  });
});
