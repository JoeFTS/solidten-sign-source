import { IS_AGENT_OAUTH_ENABLED } from '@documenso/lib/constants/agent-oauth';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import {
  approveAgentOAuthRequest,
  denyAgentOAuthRequest,
} from '@documenso/lib/server-only/agent-oauth/oauth-authorize';
import { getOwnAgentConnections, revokeOwnAgentConnection } from '@documenso/lib/server-only/agent-oauth/oauth-tokens';
import { assertApiTokenCreateStepUp } from '@documenso/lib/server-only/public-api/api-token-step-up';
import { logger } from '@documenso/lib/utils/logger';
import { z } from 'zod';

import { authenticatedProcedure, router } from '../trpc';
import {
  ZApproveAgentOAuthRequestSchema,
  ZApproveAgentOAuthResponseSchema,
  ZDenyAgentOAuthRequestSchema,
  ZDenyAgentOAuthResponseSchema,
  ZGetAgentOAuthInfoResponseSchema,
  ZGetOwnAgentConnectionsResponseSchema,
  ZRevokeOwnAgentConnectionRequestSchema,
} from './schema';

/**
 * Solid Ten Sign: the person's side of the browser sign-in for agents (the consent page and
 * "Connected assistants" in the security settings).
 *
 * None of these procedures has an OpenAPI path, so they answer a signed-in browser session
 * only: an API token or an agent cannot allow a connection.
 */
type StepUpSession = { createdAt: Date; isEmbed?: boolean; stInPersonSessionId?: string | null };

const readSession = (ctx: unknown) => (ctx as { session?: StepUpSession | null }).session ?? null;

const assertEnabled = () => {
  if (!IS_AGENT_OAUTH_ENABLED()) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Not found' });
  }
};

export const agentOAuthRouter = router({
  /** Whether this server offers the browser sign-in, for the "How to connect" steps. */
  getInfo: authenticatedProcedure
    .input(z.void())
    .output(ZGetAgentOAuthInfoResponseSchema)
    .query(() => ({ enabled: IS_AGENT_OAUTH_ENABLED() })),

  approve: authenticatedProcedure
    .input(ZApproveAgentOAuthRequestSchema)
    .output(ZApproveAgentOAuthResponseSchema)
    .mutation(async ({ input, ctx }) => {
      assertEnabled();

      // A connection is a credential, like an agent token: a sign-in from the last 10 minutes
      // in the person's own browser, and the 2FA code when 2FA is on.
      await assertApiTokenCreateStepUp({
        session: readSession(ctx),
        userId: ctx.user.id,
        twoFactorCode: input.twoFactorCode,
      });

      const result = await approveAgentOAuthRequest({
        userId: ctx.user.id,
        params: input.request,
        teamId: input.teamId,
        scopes: input.scopes,
        name: input.name,
      });

      logger.info({
        msg: 'Agent sign-in allowed',
        event: 'AGENT_OAUTH_ALLOWED',
        userId: ctx.user.id,
        teamId: input.teamId,
        clientId: input.request.clientId,
        scopes: input.scopes,
        ipAddress: ctx.metadata.requestMetadata.ipAddress,
      });

      return result;
    }),

  deny: authenticatedProcedure
    .input(ZDenyAgentOAuthRequestSchema)
    .output(ZDenyAgentOAuthResponseSchema)
    .mutation(async ({ input }) => {
      assertEnabled();

      return { redirectUrl: await denyAgentOAuthRequest(input.request) };
    }),

  getMine: authenticatedProcedure
    .input(z.void())
    .output(ZGetOwnAgentConnectionsResponseSchema)
    .query(async ({ ctx }) => await getOwnAgentConnections({ userId: ctx.user.id })),

  revokeMine: authenticatedProcedure
    .input(ZRevokeOwnAgentConnectionRequestSchema)
    .output(z.void())
    .mutation(async ({ input, ctx }) => {
      // No step-up: taking access away must always be quick.
      await revokeOwnAgentConnection({ userId: ctx.user.id, agentTokenId: input.agentTokenId });

      logger.info({ msg: 'Agent sign-in connection revoked by its owner', userId: ctx.user.id, ...input });
    }),
});
