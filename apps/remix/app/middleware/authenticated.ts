import { getOptionalSession } from '@documenso/auth/server/lib/utils/get-session';
import { getBasePath } from '@documenso/lib/constants/app';
import {
  isHeldForTwoFactorSetup,
  isTwoFactorSetupPath,
  STAFF_TWO_FACTOR_SETUP_PATH,
} from '@documenso/lib/server-only/2fa/staff-two-factor-requirement';
import { getInPersonLockId } from '@documenso/lib/server-only/in-person/in-person-lock';
import { type MiddlewareFunction, redirect } from 'react-router';

/**
 * Gate for the `_authenticated+` route tree. Lives in middleware rather than the
 * layout loader so it also runs when single fetch requests a subset of loaders
 * via `?_routes=`.
 *
 * Embed sessions only exist to sign inside an iframe and are treated as signed
 * out here.
 */
export const authenticatedMiddleware: MiddlewareFunction = async ({ request }, next) => {
  const { session, user } = await getOptionalSession(request);

  if (!session || session.isEmbed) {
    throw redirect('/signin');
  }

  // Solid Ten Sign: a sign-in handed to signers stays on the in-person screens.
  const inPersonLockId = await getInPersonLockId(session);

  if (inPersonLockId) {
    throw redirect(`/in-person/${inPersonLockId}`);
  }

  // Solid Ten Sign: a staff account without an authenticator app reaches only the page that sets it up.
  if (isHeldForTwoFactorSetup(user) && !isTwoFactorSetupPath(new URL(request.url).pathname, getBasePath())) {
    throw redirect(STAFF_TWO_FACTOR_SETUP_PATH);
  }

  return next();
};
