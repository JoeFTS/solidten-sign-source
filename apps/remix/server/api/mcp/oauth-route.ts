import { AGENT_MCP_SERVER_TITLE } from '@documenso/lib/constants/agent-mcp';
import {
  AGENT_OAUTH_SCOPES_SUPPORTED,
  getAgentOAuthEndpoints,
  getAgentOAuthIssuer,
  getAgentOAuthResource,
  IS_AGENT_OAUTH_ENABLED,
} from '@documenso/lib/constants/agent-oauth';
import { AppError } from '@documenso/lib/errors/app-error';
import {
  authenticateAgentOAuthClient,
  registerAgentOAuthClient,
} from '@documenso/lib/server-only/agent-oauth/oauth-clients';
import { AgentOAuthError } from '@documenso/lib/server-only/agent-oauth/oauth-error';
import {
  exchangeAgentOAuthCode,
  refreshAgentOAuthToken,
  revokeAgentOAuthToken,
} from '@documenso/lib/server-only/agent-oauth/oauth-tokens';
import { createRateLimit } from '@documenso/lib/server-only/rate-limit/rate-limit';
import { createRateLimitMiddleware } from '@documenso/lib/server-only/rate-limit/rate-limit-middleware';
import { type Context, Hono } from 'hono';
import { cors } from 'hono/cors';

import type { HonoEnv } from '../../router';
import { agentBodyLimit, assertAgentTransport } from './agent-request';

/**
 * Solid Ten Sign: the browser sign-in for agents (OAuth 2.1), server side.
 *
 * - `agentOAuthRoute` (under `/api/mcp/oauth`): register a program, exchange a code, refresh,
 *   revoke. These read no cookie; a program proves itself with PKCE or its client secret.
 * - `agentOAuthWellKnownRoute` (under `/.well-known`): the two discovery files.
 * - The consent page itself is an app page: `/oauth/authorize`.
 *
 * Everything answers as if it did not exist unless the sign-in is switched on.
 */
const FORM_BODY_MAX_BYTES = 32 * 1024;

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' } as const;

// Anyone can register a program, so registration is the tightest limit.
const registerRateLimit = createRateLimitMiddleware(
  createRateLimit({ action: 'api.agent-oauth.register', max: 20, window: '1h' }),
);
const tokenRateLimit = createRateLimitMiddleware(
  createRateLimit({ action: 'api.agent-oauth.token', max: 60, window: '1m' }),
);

const respondOAuthError = (c: Context<HonoEnv>, error: unknown) => {
  if (error instanceof AgentOAuthError) {
    if (error.status === 401) {
      c.header('WWW-Authenticate', 'Basic realm="Solid Ten Sign"');
    }

    return c.json(error.toBody(), error.status, NO_STORE);
  }

  if (error instanceof AppError && error.code === 'AGENT_PQ_TLS_REQUIRED') {
    return c.json({ error: 'invalid_request', error_description: error.message }, 403, NO_STORE);
  }

  c.get('logger').error(error);

  return c.json({ error: 'server_error', error_description: 'Internal server error' }, 500, NO_STORE);
};

/** The fields of a token request: a form (the standard), or JSON from a lenient program. */
const readFields = async (c: Context<HonoEnv>): Promise<Record<string, string>> => {
  const contentType = c.req.header('content-type') ?? '';
  const fields: Record<string, string> = {};

  if (contentType.includes('application/json')) {
    const body: unknown = await c.req.json().catch(() => null);

    if (body && typeof body === 'object') {
      for (const [key, value] of Object.entries(body)) {
        if (typeof value === 'string') {
          fields[key] = value;
        }
      }
    }

    return fields;
  }

  const form = new URLSearchParams(await c.req.text());

  for (const [key, value] of form.entries()) {
    // A field is sent once (RFC 6749, section 3.1).
    if (Object.hasOwn(fields, key)) {
      throw new AgentOAuthError('invalid_request', `The field "${key.slice(0, 40)}" is sent more than once.`);
    }

    fields[key] = value;
  }

  return fields;
};

/** The program's id and secret: HTTP Basic, or the fields `client_id` and `client_secret`. */
const readClientCredentials = (c: Context<HonoEnv>, fields: Record<string, string>) => {
  const basic = /^Basic ([A-Za-z0-9+/=]{1,600})$/.exec((c.req.header('authorization') ?? '').trim());

  if (basic) {
    const decoded = Buffer.from(basic[1], 'base64').toString('utf8');
    const separator = decoded.indexOf(':');

    if (separator > 0) {
      try {
        return {
          clientId: decodeURIComponent(decoded.slice(0, separator)),
          clientSecret: decodeURIComponent(decoded.slice(separator + 1)),
        };
      } catch {
        throw new AgentOAuthError('invalid_client', 'The Authorization header is not valid.', 401);
      }
    }
  }

  return { clientId: fields.client_id, clientSecret: fields.client_secret };
};

export const agentOAuthRoute = new Hono<HonoEnv>()
  .use('*', async (c, next) => (IS_AGENT_OAUTH_ENABLED() ? await next() : c.json({ error: 'Not found' }, 404)))
  /**
   * A program registers itself (RFC 7591). This gives no access: see `oauth-clients.ts`.
   */
  .post('/register', registerRateLimit, agentBodyLimit(FORM_BODY_MAX_BYTES), async (c) => {
    try {
      assertAgentTransport(c);

      const client = await registerAgentOAuthClient(await c.req.json().catch(() => null));

      c.get('logger').info({
        source: 'agent-oauth',
        event: 'AGENT_OAUTH_CLIENT_REGISTERED',
        clientId: client.client_id,
      });

      return c.json(client, 201, NO_STORE);
    } catch (error) {
      return respondOAuthError(c, error);
    }
  })
  /**
   * The token endpoint: a code for the first tokens, or a refresh token for the next pair.
   */
  .post('/token', tokenRateLimit, agentBodyLimit(FORM_BODY_MAX_BYTES), async (c) => {
    try {
      assertAgentTransport(c);

      const fields = await readFields(c);
      const client = await authenticateAgentOAuthClient(readClientCredentials(c, fields));

      if (fields.grant_type === 'authorization_code') {
        return c.json(
          await exchangeAgentOAuthCode({
            client,
            code: fields.code,
            codeVerifier: fields.code_verifier,
            redirectUri: fields.redirect_uri,
            resource: fields.resource,
          }),
          200,
          NO_STORE,
        );
      }

      if (fields.grant_type === 'refresh_token') {
        return c.json(await refreshAgentOAuthToken({ client, refreshToken: fields.refresh_token }), 200, NO_STORE);
      }

      throw new AgentOAuthError(
        'unsupported_grant_type',
        'grant_type must be "authorization_code" or "refresh_token".',
      );
    } catch (error) {
      return respondOAuthError(c, error);
    }
  })
  /**
   * RFC 7009: a program gives its token back. The answer is 200 whether the token existed or not.
   */
  .post('/revoke', tokenRateLimit, agentBodyLimit(FORM_BODY_MAX_BYTES), async (c) => {
    try {
      assertAgentTransport(c);

      const fields = await readFields(c);
      const client = await authenticateAgentOAuthClient(readClientCredentials(c, fields));

      await revokeAgentOAuthToken({ client, token: fields.token });

      return c.body(null, 200, NO_STORE);
    } catch (error) {
      return respondOAuthError(c, error);
    }
  });

/** RFC 9728: which server gives out tokens for the agent endpoint. */
export const buildProtectedResourceMetadata = () => ({
  resource: getAgentOAuthResource(),
  authorization_servers: [getAgentOAuthIssuer()],
  scopes_supported: [...AGENT_OAUTH_SCOPES_SUPPORTED],
  bearer_methods_supported: ['header'],
  resource_name: AGENT_MCP_SERVER_TITLE,
});

/** RFC 8414: where and how a program signs in. */
export const buildAuthorizationServerMetadata = () => {
  const endpoints = getAgentOAuthEndpoints();

  return {
    issuer: getAgentOAuthIssuer(),
    authorization_endpoint: endpoints.authorization,
    token_endpoint: endpoints.token,
    registration_endpoint: endpoints.registration,
    revocation_endpoint: endpoints.revocation,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [...AGENT_OAUTH_SCOPES_SUPPORTED],
    authorization_response_iss_parameter_supported: true,
    // Programs register themselves. A client ID metadata document (a web address as the
    // client id) is not accepted: it would make this server fetch an address a stranger gives.
    client_id_metadata_document_supported: false,
  };
};

const PUBLIC_FILE = { 'Cache-Control': 'public, max-age=300' } as const;

const wellKnownCors = cors({ origin: '*', allowMethods: ['GET', 'OPTIONS'], maxAge: 600 });

/**
 * The discovery files. A program looks for them at the root of the site and with the path of
 * the endpoint added, so both are served. When the sign-in is off these paths fall through to
 * the app, which answers 404 as for any unknown page.
 */
export const agentOAuthWellKnownRoute = new Hono<HonoEnv>()
  .use('/oauth-protected-resource/*', wellKnownCors)
  .use('/oauth-protected-resource', wellKnownCors)
  .use('/oauth-authorization-server/*', wellKnownCors)
  .use('/oauth-authorization-server', wellKnownCors)
  .get('/oauth-protected-resource', async (c, next) =>
    IS_AGENT_OAUTH_ENABLED() ? c.json(buildProtectedResourceMetadata(), 200, PUBLIC_FILE) : await next(),
  )
  .get('/oauth-protected-resource/*', async (c, next) =>
    IS_AGENT_OAUTH_ENABLED() ? c.json(buildProtectedResourceMetadata(), 200, PUBLIC_FILE) : await next(),
  )
  .get('/oauth-authorization-server', async (c, next) =>
    IS_AGENT_OAUTH_ENABLED() ? c.json(buildAuthorizationServerMetadata(), 200, PUBLIC_FILE) : await next(),
  )
  .get('/oauth-authorization-server/*', async (c, next) =>
    IS_AGENT_OAUTH_ENABLED() ? c.json(buildAuthorizationServerMetadata(), 200, PUBLIC_FILE) : await next(),
  );
