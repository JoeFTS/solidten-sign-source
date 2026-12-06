import {
  assertTwoFactorDisableAllowed,
  createTwoFactorSetupRequiredError,
  isHeldForTwoFactorSetup,
} from '@documenso/lib/server-only/2fa/staff-two-factor-requirement';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { getOptionalSession } from '../utils/get-session';
import type { SessionValidationResult } from './session';

/**
 * The session, or signed out when its user is held for authenticator setup. For pages and
 * routes that also serve signers by link token: a held session must not count as an identity
 * there (ACCOUNT access, prefilled name and signature), but the link itself keeps working.
 */
export const getOptionalSessionUnlessHeld = async (c: Context | Request): Promise<SessionValidationResult> => {
  const result = await getOptionalSession(c);

  if (isHeldForTwoFactorSetup(result.user)) {
    return { isAuthenticated: false, session: null, user: null };
  }

  return result;
};

// Anonymous requests pass through so the route's own `getSession` produces its usual 401.
// Answers itself instead of throwing: the main app's error handler turns an AppError into a 500.
export const rejectHeldSessionMiddleware = createMiddleware(async (c: Context, next) => {
  const { user } = await getOptionalSession(c);

  if (isHeldForTwoFactorSetup(user)) {
    const error = createTwoFactorSetupRequiredError();

    return c.json({ code: error.code, message: error.message, statusCode: 403 }, 403);
  }

  await next();
});

export const refuseTwoFactorDisableMiddleware = createMiddleware(async (_c: Context, next) => {
  assertTwoFactorDisableAllowed();

  await next();
});
