import {
  createAgentToken,
  getAgentTokens,
  revokeAgentToken,
  updateAgentToken,
} from '@documenso/lib/server-only/agent-token/manage-agent-tokens';
import { assertApiTokenCreateStepUp } from '@documenso/lib/server-only/public-api/api-token-step-up';
import { logger } from '@documenso/lib/utils/logger';
import { z } from 'zod';

import { authenticatedProcedure, router } from '../trpc';
import {
  ZCreateAgentTokenRequestSchema,
  ZCreateAgentTokenResponseSchema,
  ZGetAgentTokensRequestSchema,
  ZGetAgentTokensResponseSchema,
  ZRevokeAgentTokenRequestSchema,
  ZUpdateAgentTokenRequestSchema,
} from './schema';

/**
 * Solid Ten Sign: the Agents settings page (Team Settings, Agents).
 *
 * None of these procedures has an OpenAPI path, so they answer a signed-in browser session
 * only: an API token or an agent token cannot create, widen or list agent tokens.
 */
type StepUpSession = { createdAt: Date; isEmbed?: boolean; stInPersonSessionId?: string | null };

const readSession = (ctx: unknown) => (ctx as { session?: StepUpSession | null }).session ?? null;

export const agentTokenRouter = router({
  getMany: authenticatedProcedure
    .input(ZGetAgentTokensRequestSchema)
    .output(ZGetAgentTokensResponseSchema)
    .query(async ({ ctx }) => await getAgentTokens({ userId: ctx.user.id, teamId: ctx.teamId })),

  create: authenticatedProcedure
    .input(ZCreateAgentTokenRequestSchema)
    .output(ZCreateAgentTokenResponseSchema)
    .mutation(async ({ input, ctx }) => {
      // A token is a credential: a sign-in from the last 10 minutes, and the 2FA code.
      await assertApiTokenCreateStepUp({
        session: readSession(ctx),
        userId: ctx.user.id,
        twoFactorCode: input.twoFactorCode,
      });

      const created = await createAgentToken({
        userId: ctx.user.id,
        teamId: input.teamId,
        name: input.name,
        scopes: input.scopes,
        expiresIn: input.expiresIn,
      });

      logger.info({
        msg: 'Agent token created',
        userId: ctx.user.id,
        teamId: input.teamId,
        agentTokenId: created.id,
        scopes: input.scopes,
        hasExpiry: input.expiresIn !== null,
        ipAddress: ctx.metadata.requestMetadata.ipAddress,
      });

      return created;
    }),

  update: authenticatedProcedure
    .input(ZUpdateAgentTokenRequestSchema)
    .output(z.void())
    .mutation(async ({ input, ctx }) => {
      // Changing what a token may do is the same kind of change as making one.
      if (input.scopes !== undefined) {
        await assertApiTokenCreateStepUp({
          session: readSession(ctx),
          userId: ctx.user.id,
          twoFactorCode: input.twoFactorCode,
        });
      }

      await updateAgentToken({
        userId: ctx.user.id,
        teamId: input.teamId,
        agentTokenId: input.agentTokenId,
        name: input.name,
        scopes: input.scopes,
      });

      logger.info({
        msg: 'Agent token changed',
        userId: ctx.user.id,
        teamId: input.teamId,
        agentTokenId: input.agentTokenId,
        scopes: input.scopes,
      });
    }),

  revoke: authenticatedProcedure
    .input(ZRevokeAgentTokenRequestSchema)
    .output(z.void())
    .mutation(async ({ input, ctx }) => {
      // No step-up: taking access away must always be quick.
      await revokeAgentToken({ userId: ctx.user.id, teamId: input.teamId, agentTokenId: input.agentTokenId });

      logger.info({
        msg: 'Agent token revoked',
        userId: ctx.user.id,
        teamId: input.teamId,
        agentTokenId: input.agentTokenId,
      });
    }),
});
