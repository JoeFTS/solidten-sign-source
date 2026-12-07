import { getStEmailDefaults } from '@documenso/lib/server-only/email/get-st-email-defaults';

import { authenticatedProcedure } from '../trpc';
import { ZGetStEmailDefaultsRequestSchema, ZGetStEmailDefaultsResponseSchema } from './get-st-email-defaults.types';

export const getStEmailDefaultsRoute = authenticatedProcedure
  .input(ZGetStEmailDefaultsRequestSchema)
  .output(ZGetStEmailDefaultsResponseSchema)
  .query(async ({ input, ctx }) => {
    const { teamId, user } = ctx;
    const { envelopeId } = input;

    ctx.logger.info({
      input: {
        envelopeId,
      },
    });

    return await getStEmailDefaults({ userId: user.id, teamId, envelopeId });
  });
