import {
  AGENT_MCP_TLS_GROUP_HEADER,
  IS_AGENT_MCP_ENABLED,
  IS_AGENT_MCP_PQ_TLS_REQUIRED,
  isPostQuantumTlsGroup,
} from '@documenso/lib/constants/agent-mcp';
import { getAgentOAuthResourceMetadataUrl, IS_AGENT_OAUTH_ENABLED } from '@documenso/lib/constants/agent-oauth';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { getAgentByOAuthAccessToken } from '@documenso/lib/server-only/agent-oauth/oauth-tokens';
import {
  readAgentApiKeyHeader,
  readAgentBearerToken,
  readAgentOAuthBearerToken,
} from '@documenso/lib/server-only/agent-token/agent-token-secret';
import {
  getAgentTokenByToken,
  type VerifiedAgent,
} from '@documenso/lib/server-only/agent-token/get-agent-token-by-token';
import type { ApiRequestMetadata } from '@documenso/lib/universal/extract-request-metadata';
import { formatDocumentsPath } from '@documenso/lib/utils/teams';
import type { Context, MiddlewareHandler } from 'hono';

import type { HonoEnv } from '../../router';

/**
 * Solid Ten Sign: who is calling the agent endpoint.
 *
 * The only accepted credential is an agent token in the Authorization header. A browser
 * session, a team API token and a recipient link are all refused, so the endpoint needs no
 * CSRF check and a team API token (full rights) can never act as an agent.
 */
export type AgentContext = {
  agent: VerifiedAgent;
  /** Passed to the shared server functions. The audit user is the person behind the agent. */
  requestMetadata: ApiRequestMetadata;
};

/**
 * When the post-quantum switch is on, refuses a connection whose TLS key exchange is classical.
 * Used by every route that takes a credential: the agent endpoint and the sign-in token routes.
 */
export const assertAgentTransport = (c: Context<HonoEnv>) => {
  if (IS_AGENT_MCP_PQ_TLS_REQUIRED() && !isPostQuantumTlsGroup(c.req.header(AGENT_MCP_TLS_GROUP_HEADER))) {
    throw new AppError('AGENT_PQ_TLS_REQUIRED', {
      message:
        'This endpoint accepts only connections with a post-quantum TLS key exchange (for example X25519MLKEM768). Update the TLS library of your client.',
      statusCode: 403,
    });
  }
};

/** What a caller without a usable credential is told to do. */
export const getAgentUnauthorizedMessage = () =>
  IS_AGENT_OAUTH_ENABLED()
    ? 'This endpoint needs a sign-in or an agent token. A program that supports sign-in opens a Solid Ten Sign page where you allow the connection. Any other program sends an agent token in the header "Authorization: Bearer agt_..." (or "X-Api-Key: agt_..."); a team admin makes one in Solid Ten Sign: Team settings > Agents. A team API token does not work here.'
    : 'This endpoint needs an agent token in the header "Authorization: Bearer agt_...". A client that cannot send that header can send "X-Api-Key: agt_...". A team admin makes one in Solid Ten Sign: Team settings > Agents. A team API token does not work here.';

/** The `WWW-Authenticate` value of a 401. It points to the sign-in only when the sign-in is on. */
export const getAgentAuthenticateHeader = (hadCredential: boolean) => {
  if (!IS_AGENT_OAUTH_ENABLED()) {
    // No `resource_metadata` here: it would tell a client to start a sign-in we do not offer.
    return 'Bearer realm="Solid Ten Sign agent token"';
  }

  return [
    'Bearer realm="Solid Ten Sign"',
    ...(hadCredential ? ['error="invalid_token"'] : []),
    `resource_metadata="${getAgentOAuthResourceMetadataUrl()}"`,
  ].join(', ');
};

export const authenticateAgent = async (c: Context<HonoEnv>): Promise<AgentContext> => {
  // Off unless it is switched on: the endpoint then answers as if it did not exist.
  if (!IS_AGENT_MCP_ENABLED()) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Not found', statusCode: 404 });
  }

  assertAgentTransport(c);

  const authorization = c.req.header('authorization');
  const token = readAgentBearerToken(authorization) ?? readAgentApiKeyHeader(c.req.header('x-api-key'));
  // An access token of a browser sign-in connection. Accepted in the Authorization header only.
  const oauthToken = token || !IS_AGENT_OAUTH_ENABLED() ? null : readAgentOAuthBearerToken(authorization);

  if (!token && !oauthToken) {
    throw new AppError(AppErrorCode.UNAUTHORIZED, { message: getAgentUnauthorizedMessage(), statusCode: 401 });
  }

  const agent = token
    ? await getAgentTokenByToken({ token })
    : await getAgentByOAuthAccessToken({ token: oauthToken ?? '' });

  c.get('logger').info({
    auth: 'agent',
    source: 'mcp',
    path: c.req.path,
    userId: agent.user.id,
    agentTokenId: agent.agentTokenId,
    credential: token ? 'token' : 'sign-in',
  });

  return {
    agent,
    requestMetadata: {
      requestMetadata: c.get('context').requestMetadata,
      source: 'apiV2',
      auth: 'api',
      auditUser: { id: agent.user.id, email: agent.user.email, name: agent.user.name },
    },
  };
};

/** The page where a person reviews the draft and presses Send. */
export const formatReviewUrl = (ctx: AgentContext, envelopeId: string) =>
  `${NEXT_PUBLIC_WEBAPP_URL()}${formatDocumentsPath(ctx.agent.teamUrl)}/${envelopeId}/edit`;

export const formatDocumentUrl = (ctx: AgentContext, envelopeId: string) =>
  `${NEXT_PUBLIC_WEBAPP_URL()}${formatDocumentsPath(ctx.agent.teamUrl)}/${envelopeId}`;

export const formatAgentDownloadUrl = (path: string) => `${NEXT_PUBLIC_WEBAPP_URL()}/api/mcp/download/${path}`;

/**
 * The size limit for a request body.
 *
 * A request that states its length is refused by that number (the HTTP parser reads no more
 * than it states). A request without a length (chunked, or no body at all) is read here up to
 * the limit and handed on as a plain request, so that the handlers get the same thing from
 * every kind of caller.
 */
export const agentBodyLimit = (maxSize: number): MiddlewareHandler => {
  return async (c, next) => {
    const tooLarge = () => c.text('Payload Too Large', 413);
    const declared = c.req.header('content-length');

    if (declared !== undefined && !c.req.header('transfer-encoding')) {
      return Number(declared) > maxSize ? tooLarge() : await next();
    }

    const stream = c.req.raw.body;

    if (!stream) {
      return await next();
    }

    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;

    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      size += value.byteLength;

      if (size > maxSize) {
        await reader.cancel().catch(() => undefined);

        return tooLarge();
      }

      chunks.push(value);
    }

    const headers = new Headers(c.req.raw.headers);

    headers.delete('transfer-encoding');
    headers.set('content-length', String(size));

    c.req.raw = new Request(c.req.url, {
      method: c.req.method,
      headers,
      body: size === 0 ? undefined : Buffer.concat(chunks),
    });

    return await next();
  };
};
