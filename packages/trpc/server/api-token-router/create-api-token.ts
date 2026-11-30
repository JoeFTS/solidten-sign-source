import { captureServerEvent } from '@documenso/lib/server-only/analytics/capture-server-event';
import {
  assertApiTokenCreateStepUp,
  logApiTokenCreated,
} from '@documenso/lib/server-only/public-api/api-token-step-up';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { fireAndForget } from '@documenso/lib/universal/fire-and-forget';
import { prisma } from '@documenso/prisma';

import { authenticatedProcedure } from '../trpc';
import { ZCreateApiTokenRequestSchema, ZCreateApiTokenResponseSchema } from './create-api-token.types';

export const createApiTokenRoute = authenticatedProcedure
  .input(ZCreateApiTokenRequestSchema)
  .output(ZCreateApiTokenResponseSchema)
  .mutation(async ({ input, ctx }) => {
    const { tokenName, teamId, expirationDate } = input;

    ctx.logger.info({
      input: {
        teamId,
      },
    });

    // Solid Ten Sign (A2-16): an API token is a credential. Same step-up as the other credential
    // changes: a sign-in from the last 10 minutes in the user's own browser, and the 2FA code.
    await assertApiTokenCreateStepUp({
      session:
        (ctx as { session?: { createdAt: Date; isEmbed?: boolean; stInPersonSessionId?: string | null } | null })
          .session ?? null,
      userId: ctx.user.id,
      twoFactorCode: input.twoFactorCode,
    });

    const createdToken = await createApiToken({
      userId: ctx.user.id,
      teamId,
      tokenName,
      expiresIn: expirationDate,
    });

    logApiTokenCreated({
      userId: ctx.user.id,
      teamId,
      tokenId: createdToken.id,
      hasExpiry: expirationDate !== null,
      requestMetadata: ctx.metadata.requestMetadata,
    });

    fireAndForget(async () => {
      const team = await prisma.team.findFirst({
        where: { id: teamId },
        select: { organisationId: true },
      });

      captureServerEvent({
        event: 'App: API Token Created',
        userId: ctx.user.id,
        teamId,
        organisationId: team?.organisationId,
      });
    });

    return createdToken;
  });
