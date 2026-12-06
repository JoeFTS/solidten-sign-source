import { getOptionalSession } from '@documenso/auth/server/lib/utils/get-session';
import {
  isHeldForTwoFactorSetup,
  STAFF_TWO_FACTOR_SETUP_PATH,
} from '@documenso/lib/server-only/2fa/staff-two-factor-requirement';
import { isAdmin } from '@documenso/lib/utils/is-admin';
import { type MiddlewareFunction, redirect } from 'react-router';

export const adminMiddleware: MiddlewareFunction = async ({ request }, next) => {
  const { user } = await getOptionalSession(request);

  if (!user || !isAdmin(user)) {
    throw redirect('/');
  }

  // Solid Ten Sign: no admin page for a staff account without an authenticator app.
  if (isHeldForTwoFactorSetup(user)) {
    throw redirect(STAFF_TWO_FACTOR_SETUP_PATH);
  }

  return next();
};
