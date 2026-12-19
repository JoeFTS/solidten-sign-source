import { IS_AGENT_MCP_ENABLED } from '@documenso/lib/constants/agent-mcp';
import { isAgentToolAllowed } from '@documenso/lib/constants/agent-tools';
import { AppError } from '@documenso/lib/errors/app-error';
import { runAsAgent } from '@documenso/lib/server-only/agent-token/agent-context';
import { createRateLimit } from '@documenso/lib/server-only/rate-limit/rate-limit';
import { createRateLimitMiddleware } from '@documenso/lib/server-only/rate-limit/rate-limit-middleware';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { type Context, Hono } from 'hono';
import { cors } from 'hono/cors';

import type { HonoEnv } from '../../router';
import { type AgentContext, agentBodyLimit, authenticateAgent, getAgentAuthenticateHeader } from './agent-request';
import { downloadCertificate, downloadSignedItem } from './downloads';
import { agentOAuthRoute } from './oauth-route';
import { AGENT_PDF_MAX_BYTES, storeAgentPdf } from './pdf-upload';
import { buildAgentMcpServer } from './server';
import { buildServerCard, SERVER_CARD_MEDIA_TYPE } from './server-card';

/**
 * Solid Ten Sign: the agent endpoint, `/api/mcp`.
 *
 * A Model Context Protocol server (Streamable HTTP, stateless, JSON answers) for automation
 * agents. Agents prepare drafts and read status; a person reviews, sends and signs. The whole
 * module is ours: nothing here is upstream code, and the only hook is the mount in `router.ts`.
 *
 * - Auth: an agent token only (`agent-request.ts`). No cookie is read, so no CSRF check applies.
 * - Scopes: a tool exists for a token only when the token has the tool's scope (`server.ts`).
 * - Audit: every row written during a request names the agent and its token (`runAsAgent`).
 */
const MCP_BODY_MAX_BYTES = 6 * 1024 * 1024;

const agentRateLimit = createRateLimitMiddleware(createRateLimit({ action: 'api.agent-mcp', max: 120, window: '1m' }));

const respondError = (c: Context<HonoEnv>, error: unknown) => {
  if (error instanceof AppError) {
    const { status: mappedStatus, body } = AppError.toRestAPIError(error);
    // Our own error codes carry their status; the shared mapping knows only the upstream codes.
    const status = (error.statusCode ?? mappedStatus) as typeof mappedStatus;

    if (status === 401) {
      c.header('WWW-Authenticate', getAgentAuthenticateHeader(Boolean(c.req.header('authorization'))));
    }

    // The texts of our own codes (AGENT_...) are written for the caller; others stay generic.
    const message = error.code.startsWith('AGENT_') ? error.message : body.message;

    return c.json({ error: message, code: error.code }, status);
  }

  c.get('logger').error(error);

  return c.json({ error: 'Internal server error' }, 500);
};

/** Authenticates, then runs the handler as the agent so audit rows carry its name. */
const asAgent = async (
  c: Context<HonoEnv>,
  handler: (ctx: AgentContext) => Promise<Response>,
  requiredTool?: string,
): Promise<Response> => {
  try {
    const ctx = await authenticateAgent(c);

    if (requiredTool && !isAgentToolAllowed(requiredTool, ctx.agent.scopes)) {
      throw new AppError('AGENT_SCOPE_MISSING', {
        message: 'This agent token does not have the permission for this action.',
        statusCode: 403,
      });
    }

    return await runAsAgent(ctx.agent, async () => await handler(ctx));
  } catch (error) {
    return respondError(c, error);
  }
};

export const mcpRoute = new Hono<HonoEnv>()
  // Off unless it is switched on: every path then answers as if the endpoint did not exist.
  .use('*', async (c, next) => (IS_AGENT_MCP_ENABLED() ? await next() : c.json({ error: 'Not found' }, 404)))
  // Browser-based clients: the endpoint reads no cookie, so any origin may call it with a token,
  // as on /api/v1 and /api/v2. No credentials mode, so a browser never adds a session to a call.
  .use(
    '*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: [
        'Authorization',
        'X-Api-Key',
        'Content-Type',
        'Accept',
        'MCP-Protocol-Version',
        'Mcp-Session-Id',
        'Mcp-Method',
        'Mcp-Name',
        'Last-Event-ID',
      ],
      exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id'],
      maxAge: 600,
    }),
  )
  .use('*', agentRateLimit)
  /**
   * The browser sign-in for agents: register, token, revoke (`oauth-route.ts`). Off by default.
   */
  .route('/oauth', agentOAuthRoute)
  /**
   * The MCP endpoint. One JSON-RPC message per POST, answered as JSON.
   */
  .post('/', agentBodyLimit(MCP_BODY_MAX_BYTES), async (c) =>
    asAgent(c, async (ctx) => {
      const logger = c.get('logger');

      const server = buildAgentMcpServer(ctx, (data) =>
        logger.info({ source: 'mcp', agentTokenId: ctx.agent.agentTokenId, userId: ctx.agent.user.id, ...data }),
      );

      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      try {
        await server.connect(transport);

        return await transport.handleRequest(c.req.raw);
      } finally {
        await server.close().catch(() => undefined);
      }
    }),
  )
  /**
   * Stateless server: there is no event stream to open and no session to end.
   */
  .on(['GET', 'DELETE'], '/', (c) =>
    c.json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }, 405, {
      Allow: 'POST',
    }),
  )
  /**
   * The MCP Server Card: a public file that says how to connect. No token needed, no secrets in it.
   */
  .get('/server-card', (c) =>
    c.body(JSON.stringify(buildServerCard(), null, 2), 200, {
      'Content-Type': SERVER_CARD_MEDIA_TYPE,
      'Cache-Control': 'public, max-age=3600',
    }),
  )
  /**
   * Upload a PDF for `draft_from_pdf`. The body is the PDF itself (Content-Type application/pdf).
   */
  .post('/upload', async (c) =>
    asAgent(
      c,
      async (ctx) => {
        const declaredLength = Number(c.req.header('content-length') ?? 0);

        if (declaredLength > AGENT_PDF_MAX_BYTES()) {
          return c.json({ error: 'The PDF is too large.' }, 413);
        }

        const bytes = new Uint8Array(await c.req.arrayBuffer());
        const fileName = c.req.query('fileName') ?? 'document.pdf';

        return c.json(await storeAgentPdf(ctx, bytes, fileName));
      },
      'draft_from_pdf',
    ),
  )
  .get('/download/item/:envelopeItemId', async (c) =>
    asAgent(c, async (ctx) => await downloadSignedItem(c, ctx, c.req.param('envelopeItemId')), 'download_signed'),
  )
  .get('/download/certificate/:envelopeId', async (c) =>
    asAgent(c, async (ctx) => await downloadCertificate(c, ctx, c.req.param('envelopeId')), 'download_signed'),
  );
