import { adminResetTwoFactor } from '@documenso/lib/server-only/2fa/admin-reset-two-factor';

import { adminProcedure } from '../trpc';
import { ZResetTwoFactorRequestSchema, ZResetTwoFactorResponseSchema } from './reset-two-factor-authentication.types';

export const resetTwoFactorRoute = adminProcedure
  .input(ZResetTwoFactorRequestSchema)
  .output(ZResetTwoFactorResponseSchema)
  .mutation(async ({ input, ctx }) => {
    const { userId } = input;

    ctx.logger.info({
      input: {
        userId,
      },
    });

    // Solid Ten Sign: the reset also ends the user's sessions and leaves a security log entry.
    await adminResetTwoFactor({
      userId,
      adminUserId: ctx.user.id,
      requestMetadata: ctx.metadata.requestMetadata,
    });
  });
