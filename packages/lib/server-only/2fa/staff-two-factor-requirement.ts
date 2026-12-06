import { AppError, AppErrorCode } from '../../errors/app-error';
import { env } from '../../utils/env';

/**
 * Solid Ten Sign: every staff account must have the authenticator app (TOTP) enrolled.
 *
 * A "held" user has a browser session but no TOTP while the rule is on. A held user reaches
 * only the security settings page (to enrol) and `/api/auth/*`; everywhere else the session
 * is refused, or treated as signed out where the route also serves signers by link token.
 *
 * Every gate calls this module so the condition lives in one place. Callers pass the user
 * loaded with the session on this request (`validateSessionToken` reads it from the database
 * each time), so the gate opens on the first request after enrolment and closes on the first
 * request after an admin reset. API tokens never pass through here.
 */

export const STAFF_TWO_FACTOR_SETUP_PATH = '/settings/security';

export const TWO_FACTOR_SETUP_REQUIRED_MESSAGE =
  'Solid Ten Sign needs an authenticator app on every staff account. Set it up in your security settings to continue.';

export const TWO_FACTOR_DISABLE_NOT_ALLOWED_CODE = 'TWO_FACTOR_DISABLE_NOT_ALLOWED';

export const TWO_FACTOR_DISABLE_NOT_ALLOWED_MESSAGE =
  'Solid Ten Sign needs an authenticator app on every staff account, so it cannot be turned off.';

type HoldableUser = { twoFactorEnabled: boolean } | null | undefined;

export const isStaffTwoFactorRequired = (): boolean => env('NEXT_PRIVATE_ST_REQUIRE_STAFF_2FA') === 'true';

export const isHeldForTwoFactorSetup = (user: HoldableUser): boolean => {
  if (!user || user.twoFactorEnabled) {
    return false;
  }

  return isStaffTwoFactorRequired();
};

export const createTwoFactorSetupRequiredError = () =>
  new AppError(AppErrorCode.TWO_FACTOR_SETUP_REQUIRED, {
    message: TWO_FACTOR_SETUP_REQUIRED_MESSAGE,
    userMessage: TWO_FACTOR_SETUP_REQUIRED_MESSAGE,
    statusCode: 403,
  });

export const assertNotHeldForTwoFactorSetup = (user: HoldableUser): void => {
  if (isHeldForTwoFactorSetup(user)) {
    throw createTwoFactorSetupRequiredError();
  }
};

export const assertTwoFactorDisableAllowed = (): void => {
  if (isStaffTwoFactorRequired()) {
    throw new AppError(TWO_FACTOR_DISABLE_NOT_ALLOWED_CODE, {
      message: TWO_FACTOR_DISABLE_NOT_ALLOWED_MESSAGE,
      userMessage: TWO_FACTOR_DISABLE_NOT_ALLOWED_MESSAGE,
      statusCode: 403,
    });
  }
};

/**
 * True for the setup page itself, including the single fetch data request for it
 * (`/settings/security.data`). Only the index page: the other security sub-pages are refused.
 */
export const isTwoFactorSetupPath = (pathname: string, basePath = ''): boolean => {
  let path = pathname;

  if (basePath && (path === basePath || path.startsWith(`${basePath}/`))) {
    path = path.slice(basePath.length) || '/';
  }

  path = path.replace(/\.data$/, '').replace(/\/+$/, '');

  return path === STAFF_TWO_FACTOR_SETUP_PATH;
};
