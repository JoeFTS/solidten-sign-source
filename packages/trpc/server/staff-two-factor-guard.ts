import {
  createTwoFactorSetupRequiredError,
  isHeldForTwoFactorSetup,
  TWO_FACTOR_SETUP_REQUIRED_MESSAGE,
} from '@documenso/lib/server-only/2fa/staff-two-factor-requirement';
import { TRPCError } from '@trpc/server';

/**
 * Solid Ten Sign: refuse a session whose user is held for authenticator setup. A TRPCError so
 * the caller gets FORBIDDEN / HTTP 403; the AppError cause carries the code to the client.
 */
export const assertTrpcSessionNotHeld = (user: { twoFactorEnabled: boolean }): void => {
  if (isHeldForTwoFactorSetup(user)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: TWO_FACTOR_SETUP_REQUIRED_MESSAGE,
      cause: createTwoFactorSetupRequiredError(),
    });
  }
};
