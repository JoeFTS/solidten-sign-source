import { getOptionalSession } from '@documenso/auth/server/lib/utils/get-session';
import { limitsHandler } from '@documenso/ee/server-only/limits/handler';
import {
  isHeldForTwoFactorSetup,
  TWO_FACTOR_SETUP_REQUIRED_MESSAGE,
} from '@documenso/lib/server-only/2fa/staff-two-factor-requirement';

import type { Route } from './+types/limits';

export async function loader({ request }: Route.LoaderArgs) {
  // Solid Ten Sign: no account data for a staff account held for authenticator setup.
  const { user } = await getOptionalSession(request);

  if (isHeldForTwoFactorSetup(user)) {
    return Response.json({ error: TWO_FACTOR_SETUP_REQUIRED_MESSAGE }, { status: 403 });
  }

  return limitsHandler(request);
}
