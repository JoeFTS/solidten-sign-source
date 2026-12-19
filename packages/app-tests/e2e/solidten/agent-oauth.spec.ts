import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { connect as openSocket } from 'node:net';
import { AGENT_OAUTH_REPLACED_ROWS_KEPT, IS_AGENT_OAUTH_ENABLED } from '@documenso/lib/constants/agent-oauth';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { DOCUMENSO_ENCRYPTION_KEY } from '@documenso/lib/constants/crypto';
import { enableTwoFactorAuthentication } from '@documenso/lib/server-only/2fa/enable-2fa';
import { setupTwoFactorAuthentication } from '@documenso/lib/server-only/2fa/setup-2fa';
import {
  type AgentOAuthAuthorizeParams,
  approveAgentOAuthRequest,
} from '@documenso/lib/server-only/agent-oauth/oauth-authorize';
import { hashOAuthSecret } from '@documenso/lib/server-only/agent-oauth/oauth-secrets';
import { revokeOwnAgentConnection } from '@documenso/lib/server-only/agent-oauth/oauth-tokens';
import { revokeAgentToken, updateAgentToken } from '@documenso/lib/server-only/agent-token/manage-agent-tokens';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { symmetricDecrypt } from '@documenso/lib/universal/crypto';
import { prisma } from '@documenso/prisma';
import { seedDraftDocument, seedPendingDocument } from '@documenso/prisma/seed/documents';
import { seedTeamMember } from '@documenso/prisma/seed/teams';
import { seedTemplate } from '@documenso/prisma/seed/templates';
import { seedUser } from '@documenso/prisma/seed/users';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { DocumentStatus, type Team, TeamMemberRole, type User } from '@prisma/client';
import { base32 } from '@scure/base';
import { generateHOTP } from 'oslo/otp';

import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

/**
 * Solid Ten Sign: the browser sign-in for agents (OAuth 2.1 with PKCE).
 *
 * The rules under test: a sign-in result goes only to a known return address; a code and a
 * refresh token work once; a connection is an agent with the same limits as an agent token
 * (it prepares, a person sends and signs); a person or an admin can end it at once.
 *
 * Needs NEXT_PRIVATE_ST_AGENT_MCP_ENABLED and NEXT_PRIVATE_ST_AGENT_OAUTH_ENABLED set to "true".
 */
const WEBAPP = NEXT_PUBLIC_WEBAPP_URL();
const MCP_URL = `${WEBAPP}/api/mcp`;
const OAUTH = `${MCP_URL}/oauth`;
const REDIRECT = 'http://127.0.0.1:47811/callback';

test.describe.configure({ mode: 'parallel' });

test.skip(!IS_AGENT_OAUTH_ENABLED(), 'The browser sign-in for agents is switched off in this environment.');

const pkce = () => {
  const verifier = randomBytes(40).toString('base64url');

  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

const register = async (request: APIRequestContext, body: Record<string, unknown> = {}) => {
  const res = await request.post(`${OAUTH}/register`, {
    data: { client_name: 'Lab assistant', redirect_uris: [REDIRECT], ...body },
  });

  return { status: res.status(), json: await res.json() };
};

const tokenCall = async (
  request: APIRequestContext,
  form: Record<string, string>,
  headers: Record<string, string> = {},
) => {
  const res = await request.post(`${OAUTH}/token`, { form, headers });

  return { status: res.status(), json: await res.json(), headers: res.headers() };
};

const paramsFor = (clientId: string, challenge: string, extra: Partial<AgentOAuthAuthorizeParams> = {}) =>
  ({
    clientId,
    redirectUri: REDIRECT,
    responseType: 'code',
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    scope: null,
    state: 'st-1',
    resource: MCP_URL,
    ...extra,
  }) satisfies AgentOAuthAuthorizeParams;

/** The person's Allow, without the browser: the same function the consent page calls. */
const allow = async (user: User, team: Team, clientId: string, challenge: string, scopes = ['read', 'draft']) => {
  const { redirectUrl } = await approveAgentOAuthRequest({
    userId: user.id,
    params: paramsFor(clientId, challenge),
    teamId: team.id,
    scopes,
  });

  return new URL(redirectUrl);
};

/** A complete sign-in: register, allow, exchange. */
const connect = async (request: APIRequestContext, user: User, team: Team, scopes?: string[]) => {
  const { json: client } = await register(request);
  const { verifier, challenge } = pkce();
  const back = await allow(user, team, client.client_id, challenge, scopes);
  const code = back.searchParams.get('code') ?? '';

  const { status, json } = await tokenCall(request, {
    grant_type: 'authorization_code',
    client_id: client.client_id,
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    resource: MCP_URL,
  });

  expect(status, JSON.stringify(json)).toBe(200);

  return { clientId: client.client_id as string, code, verifier, tokens: json as Record<string, string> };
};

const rpc = async (request: APIRequestContext, token: string, method: string, params?: unknown) => {
  const res = await request.post(MCP_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    data: { jsonrpc: '2.0', id: 1, method, params },
  });

  const text = await res.text();

  return { status: res.status(), json: text.startsWith('{') ? JSON.parse(text) : null, headers: res.headers() };
};

const callTool = async (
  request: APIRequestContext,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
) => {
  const { status, json } = await rpc(request, token, 'tools/call', { name, arguments: args });

  expect(status).toBe(200);

  return {
    refused: Boolean(json.error) || json.result?.isError === true,
    data: json.result?.structuredContent ?? null,
  };
};

const connectionOf = async (clientId: string) =>
  await prisma.agentToken.findFirstOrThrow({ where: { oauthClientId: clientId } });

test.describe('agent sign-in: discovery and registration', () => {
  test('a caller without a credential is pointed to the sign-in, and the two discovery files agree', async ({
    request,
  }) => {
    const unauth = await request.post(MCP_URL, { data: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });

    expect(unauth.status()).toBe(401);
    expect(unauth.headers()['www-authenticate']).toContain(
      `resource_metadata="${WEBAPP}/.well-known/oauth-protected-resource/api/mcp"`,
    );

    for (const path of ['/.well-known/oauth-protected-resource/api/mcp', '/.well-known/oauth-protected-resource']) {
      const prm = await (await request.get(`${WEBAPP}${path}`)).json();

      expect(prm.resource).toBe(MCP_URL);
      expect(prm.authorization_servers).toEqual([WEBAPP]);
    }

    const meta = await (await request.get(`${WEBAPP}/.well-known/oauth-authorization-server`)).json();

    expect(meta.issuer).toBe(WEBAPP);
    expect(meta.authorization_endpoint).toBe(`${WEBAPP}/oauth/authorize`);
    expect(meta.token_endpoint).toBe(`${OAUTH}/token`);
    expect(meta.registration_endpoint).toBe(`${OAUTH}/register`);
    expect(meta.code_challenge_methods_supported).toEqual(['S256']);
    expect(meta.response_types_supported).toEqual(['code']);
    expect(meta.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
    expect(meta.authorization_response_iss_parameter_supported).toBe(true);
    expect(meta.client_id_metadata_document_supported).toBe(false);
    expect(JSON.stringify(meta)).not.toMatch(/jwks|id_token/);
  });

  test('registration accepts known return addresses only, and gives a secret only when asked', async ({ request }) => {
    for (const uri of [
      'https://evil.example/callback',
      'https://chatgpt.com.evil.example/connector/oauth/x',
      'https://chatgpt.com/connector/oauth/../../evil',
      'http://192.168.1.10:8080/callback',
      'javascript:alert(1)',
    ]) {
      const refused = await register(request, { redirect_uris: [uri] });

      expect(refused.status, uri).toBe(400);
      expect(refused.json.error, uri).toBe('invalid_redirect_uri');
    }

    // One bad address refuses the whole registration.
    expect((await register(request, { redirect_uris: [REDIRECT, 'https://evil.example/cb'] })).status).toBe(400);
    expect((await register(request, { redirect_uris: [] })).json.error).toBe('invalid_client_metadata');
    expect((await register(request, { token_endpoint_auth_method: 'private_key_jwt' })).json.error).toBe(
      'invalid_client_metadata',
    );
    expect((await register(request, { grant_types: ['client_credentials'] })).json.error).toBe(
      'invalid_client_metadata',
    );

    const open = await register(request, {
      redirect_uris: ['https://chatgpt.com/connector/oauth/abc', 'https://claude.ai/api/mcp/auth_callback'],
      client_name: 'Evil\nLine two',
    });

    expect(open.status).toBe(201);
    expect(open.json.client_id).toMatch(/^stc_/);
    expect(open.json.client_secret).toBeUndefined();
    expect(open.json.client_name).toBe('Evil Line two');

    const closed = await register(request, {
      redirect_uris: ['https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect'],
      token_endpoint_auth_method: 'client_secret_post',
    });

    expect(closed.status).toBe(201);
    expect(closed.json.client_secret).toMatch(/^scs_/);

    // Only the hash of the secret is stored.
    const stored = await prisma.agentOAuthClient.findUniqueOrThrow({ where: { id: closed.json.client_id } });

    expect(stored.clientSecretHash).not.toContain(closed.json.client_secret);
    expect(stored.clientSecretHash).toHaveLength(128);
  });
});

test.describe('agent sign-in: the consent page', () => {
  test('a signed-out visitor signs in first; a bad request is never sent anywhere', async ({ page, request }) => {
    const { json: client } = await register(request);
    const { challenge } = pkce();

    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'abc',
    });

    await page.goto(`${WEBAPP}/oauth/authorize?${query}`);
    await expect(page).toHaveURL(/\/signin\?returnTo=/);
    expect(decodeURIComponent(page.url())).toContain(`/oauth/authorize?client_id=${client.client_id}`);

    const { user } = await seedUser();

    await apiSignin({ page, email: user.email });

    // An unknown program, and a return address the program did not register: an error page, no redirect.
    for (const change of [{ client_id: 'stc_unknown' }, { redirect_uri: 'https://chatgpt.com/connector/oauth/zzz' }]) {
      await page.goto(`${WEBAPP}/oauth/authorize?${new URLSearchParams({ ...Object.fromEntries(query), ...change })}`);
      await expect(page.getByTestId('agent-oauth-invalid')).toBeVisible();
      await expect(page.getByTestId('agent-oauth-allow')).toHaveCount(0);
      expect(new URL(page.url()).origin).toBe(new URL(WEBAPP).origin);
    }

    // A known program without PKCE: the program is told, with `iss`, and no code.
    const noPkce = new URLSearchParams(query);

    noPkce.delete('code_challenge');

    const answer = await page.context().request.get(`${WEBAPP}/oauth/authorize?${noPkce}`, { maxRedirects: 0 });

    expect(answer.status()).toBe(302);

    const back = new URL(answer.headers().location);

    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);

    expect(back.searchParams.get('error')).toBe('invalid_request');
    expect(back.searchParams.get('state')).toBe('abc');
    expect(back.searchParams.get('iss')).toBe(WEBAPP);
    expect(back.searchParams.get('code')).toBeNull();
  });

  test('a person allows a program; it gets read and draft only, and the code works once', async ({ page, request }) => {
    const { user, team } = await seedUser();
    const { json: client } = await register(request, { client_name: 'Lab assistant' });
    const { verifier, challenge } = pkce();

    await apiSignin({ page, email: user.email });
    await page.route('http://127.0.0.1:47811/**', async (route) => await route.fulfill({ status: 200, body: 'ok' }));

    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: REDIRECT,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      // The program asks for everything. The person is still shown remind and cancel unticked.
      scope: 'read draft remind cancel offline_access',
      state: 'xyz',
      resource: MCP_URL,
    });

    await page.goto(`${WEBAPP}/oauth/authorize?${query}`);

    await expect(page.getByTestId('agent-oauth-title')).toContainText('Lab assistant');
    await expect(page.getByTestId('agent-oauth-returns-to')).toContainText('a program on this computer');
    await expect(page.getByTestId('agent-oauth-scope-read')).toBeChecked();
    await expect(page.getByTestId('agent-oauth-scope-draft')).toBeChecked();
    await expect(page.getByTestId('agent-oauth-scope-remind')).not.toBeChecked();
    await expect(page.getByTestId('agent-oauth-scope-cancel')).not.toBeChecked();

    // Nothing exists before the person presses Allow.
    expect(await prisma.agentToken.count({ where: { oauthClientId: client.client_id } })).toBe(0);

    // The dev server sends the page before its scripts run: press Allow until it takes effect.
    await expect(async () => {
      await page
        .getByTestId('agent-oauth-allow')
        .click({ timeout: 2000 })
        .catch(() => undefined);
      await page.waitForURL(/127\.0\.0\.1:47811\/callback\?/, { timeout: 3000 });
    }).toPass({ timeout: 30_000 });

    const back = new URL(page.url());
    const code = back.searchParams.get('code') ?? '';

    expect(code).toMatch(/^agc_/);
    expect(back.searchParams.get('state')).toBe('xyz');
    expect(back.searchParams.get('iss')).toBe(WEBAPP);

    const exchange = { grant_type: 'authorization_code', client_id: client.client_id, code, redirect_uri: REDIRECT };

    // The wrong verifier does not use the code up.
    const wrong = await tokenCall(request, { ...exchange, code_verifier: 'w'.repeat(50) });

    expect(wrong.status).toBe(400);
    expect(wrong.json.error).toBe('invalid_grant');

    const first = await tokenCall(request, { ...exchange, code_verifier: verifier });

    expect(first.status, JSON.stringify(first.json)).toBe(200);
    expect(first.json.token_type).toBe('Bearer');
    expect(first.json.access_token).toMatch(/^ago_/);
    expect(first.json.refresh_token).toMatch(/^agr_/);
    expect(first.json.scope).toBe('read draft');
    expect(first.json.expires_in).toBe(3600);
    expect(first.headers['cache-control']).toContain('no-store');

    const connection = await connectionOf(client.client_id);

    expect(connection.name).toBe('Lab assistant');
    expect(connection.scopes).toEqual(['read', 'draft']);
    expect(connection.teamId).toBe(team.id);
    expect(connection.createdByUserId).toBe(user.id);

    const tools = await rpc(request, first.json.access_token, 'tools/list');

    expect(tools.status).toBe(200);
    expect(tools.json.result.tools.length).toBe(10);

    // The same code again: refused, and the connection it made is ended.
    const second = await tokenCall(request, { ...exchange, code_verifier: verifier });

    expect(second.status).toBe(400);
    expect(second.json.error).toBe('invalid_grant');
    expect((await rpc(request, first.json.access_token, 'tools/list')).status).toBe(401);
    expect((await connectionOf(client.client_id)).revokedAt).not.toBeNull();

    // The Agents page shows the connection as a sign-in, revoked.
    await page.goto(`${WEBAPP}/t/${team.url}/settings/agents`);
    await expect(page.getByTestId('agent-row-sign-in')).toContainText('Lab assistant');
  });
});

test.describe('agent sign-in: a connection is an agent with the same limits', () => {
  let user: User, team: Team;

  test.beforeEach(async () => {
    ({ user, team } = await seedUser());
  });

  test('cannot send, sign, remind, cancel or change a document that is not a draft', async ({ request }) => {
    const { tokens } = await connect(request, user, team);
    const token = tokens.access_token;

    const draft = await seedDraftDocument(user, team.id, ['signer@example.com'], { internalVersion: 2 });
    const pending = await seedPendingDocument(user, team.id, ['signer@example.com'], { internalVersion: 2 });

    const { json } = await rpc(request, token, 'tools/list');
    const names: string[] = json.result.tools.map((tool: { name: string }) => tool.name);

    expect(names).not.toContain('send_reminder');
    expect(names).not.toContain('cancel_envelope');

    for (const name of names) {
      expect(name).not.toMatch(/^(send|sign|distribute|complete)/);
    }

    for (const name of ['send_document', 'send_for_signature', 'sign_document', 'send_reminder', 'cancel_envelope']) {
      for (const envelopeId of [draft.id, pending.id]) {
        expect((await callTool(request, token, name, { envelopeId })).refused, name).toBe(true);
      }
    }

    const edit = await callTool(request, token, 'set_recipients_and_fields', {
      envelopeId: pending.id,
      recipients: [{ email: 'other@example.com', name: 'Other', role: 'SIGNER' }],
    });

    expect(edit.refused).toBe(true);

    const status = async (id: string) => (await prisma.envelope.findUniqueOrThrow({ where: { id } })).status;

    expect(await status(draft.id)).toBe(DocumentStatus.DRAFT);
    expect(await status(pending.id)).toBe(DocumentStatus.PENDING);

    // It can read, as the person who allowed it.
    expect((await callTool(request, token, 'get_status', { envelopeId: draft.id })).refused).toBe(false);
  });

  test('its tokens work nowhere but the agent endpoint, and only in the Authorization header', async ({ request }) => {
    const { tokens } = await connect(request, user, team);

    for (const secret of [tokens.access_token, tokens.refresh_token]) {
      for (const url of [`${WEBAPP}/api/v1/documents`, `${WEBAPP}/api/v2/envelope`]) {
        for (const value of [secret, `Bearer ${secret}`]) {
          const res = await request.get(url, { headers: { Authorization: value } });

          expect(res.status(), url).toBeGreaterThanOrEqual(400);
        }
      }
    }

    // A refresh token is not an access token, and an access token is not accepted in X-Api-Key.
    expect((await rpc(request, tokens.refresh_token, 'tools/list')).status).toBe(401);

    const viaApiKey = await request.post(MCP_URL, {
      headers: { 'X-Api-Key': tokens.access_token, 'Content-Type': 'application/json' },
      data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });

    expect(viaApiKey.status()).toBe(401);

    // A team API token cannot be used at the token endpoint or as an access token.
    const api = await createApiToken({ userId: user.id, teamId: team.id, tokenName: 'api', expiresIn: null });

    expect((await rpc(request, api.token, 'tools/list')).status).toBe(401);
  });

  test('a member connects with read and draft; only a manager can add remind or cancel', async ({ request }) => {
    const member = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MEMBER });
    const outsider = (await seedUser()).user;

    const { json: client } = await register(request);
    const { challenge } = pkce();

    await expect(allow(member, team, client.client_id, challenge, ['read', 'draft', 'cancel'])).rejects.toThrow();
    await expect(allow(member, team, client.client_id, challenge, ['remind'])).rejects.toThrow();
    await expect(allow(outsider, team, client.client_id, challenge)).rejects.toThrow();
    await expect(allow(member, team, client.client_id, challenge, [])).rejects.toThrow();
    await expect(allow(member, team, client.client_id, challenge, ['admin'])).rejects.toThrow();

    expect(await prisma.agentOAuthCode.count({ where: { clientId: client.client_id } })).toBe(0);

    const asMember = await connect(request, member, team);
    const memberConnection = await connectionOf(asMember.clientId);

    expect(memberConnection.createdByUserId).toBe(member.id);
    expect(memberConnection.scopes).toEqual(['read', 'draft']);

    // The manager of the team can give the opt-in permissions.
    const asOwner = await connect(request, user, team, ['read', 'draft', 'cancel']);
    const { json } = await rpc(request, asOwner.tokens.access_token, 'tools/list');

    expect(json.result.tools.map((tool: { name: string }) => tool.name)).toContain('cancel_envelope');
    expect(asOwner.tokens.scope).toBe('read draft cancel');

    // The member's connection ends when the member leaves the team.
    await prisma.organisationMember.deleteMany({ where: { userId: member.id } });

    expect((await rpc(request, asMember.tokens.access_token, 'tools/list')).status).toBe(401);
  });
});

test.describe('agent sign-in: token life', () => {
  let user: User, team: Team;

  test.beforeEach(async () => {
    ({ user, team } = await seedUser());
  });

  test('a code is bound to its program, its return address, its verifier and its time', async ({ request }) => {
    const { json: client } = await register(request);
    const { json: other } = await register(request);
    const { verifier, challenge } = pkce();

    const codeFor = async () => (await allow(user, team, client.client_id, challenge)).searchParams.get('code') ?? '';
    const base = { grant_type: 'authorization_code', client_id: client.client_id, code_verifier: verifier };

    const cases: Array<[string, Record<string, string>]> = [
      ['another program', { ...base, client_id: other.client_id, code: await codeFor() }],
      ['another return address', { ...base, code: await codeFor(), redirect_uri: 'http://127.0.0.1:47811/other' }],
      ['no verifier', { grant_type: 'authorization_code', client_id: client.client_id, code: await codeFor() }],
      ['an unknown code', { ...base, code: 'agc_unknown' }],
    ];

    for (const [label, form] of cases) {
      const res = await tokenCall(request, form);

      expect(res.status, label).toBe(400);
      expect(res.json.error, label).toBe('invalid_grant');
    }

    const wrongResource = await tokenCall(request, {
      ...base,
      code: await codeFor(),
      resource: 'https://other.example/api',
    });

    expect(wrongResource.json.error).toBe('invalid_target');

    const old = await codeFor();

    await prisma.agentOAuthCode.updateMany({
      where: { clientId: client.client_id, usedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expect((await tokenCall(request, { ...base, code: old })).json.error).toBe('invalid_grant');

    expect((await tokenCall(request, { ...base, client_id: 'stc_unknown', code: old })).status).toBe(401);
    expect((await tokenCall(request, { grant_type: 'password', client_id: client.client_id })).json.error).toBe(
      'unsupported_grant_type',
    );
    expect(
      (await tokenCall(request, { grant_type: 'client_credentials', client_id: client.client_id })).json.error,
    ).toBe('unsupported_grant_type');

    expect(await prisma.agentToken.count({ where: { oauthClientId: client.client_id } })).toBe(0);
  });

  test('a refresh token is replaced at each use; a late second use ends the connection', async ({ request }) => {
    const { clientId, tokens } = await connect(request, user, team);
    const refresh = (refresh_token: string) =>
      tokenCall(request, { grant_type: 'refresh_token', client_id: clientId, refresh_token });

    const next = await refresh(tokens.refresh_token);

    expect(next.status, JSON.stringify(next.json)).toBe(200);
    expect(next.json.refresh_token).not.toBe(tokens.refresh_token);
    expect(next.json.access_token).not.toBe(tokens.access_token);
    expect((await rpc(request, next.json.access_token, 'tools/list')).status).toBe(200);

    // A repeat within a minute (a retry) is refused and harms nothing.
    const retry = await refresh(tokens.refresh_token);

    expect(retry.status).toBe(400);
    expect(retry.json.error).toBe('invalid_grant');
    expect((await rpc(request, next.json.access_token, 'tools/list')).status).toBe(200);

    // Another program cannot use the refresh token.
    const { json: other } = await register(request);
    const stolen = await tokenCall(request, {
      grant_type: 'refresh_token',
      client_id: other.client_id,
      refresh_token: next.json.refresh_token,
    });

    expect(stolen.json.error).toBe('invalid_grant');

    // The old refresh token again after the grace time: it was copied. The connection ends.
    await prisma.agentOAuthToken.updateMany({
      where: { clientId, replacedAt: { not: null } },
      data: { replacedAt: new Date(Date.now() - 5 * 60 * 1000) },
    });

    expect((await refresh(tokens.refresh_token)).json.error).toBe('invalid_grant');
    expect((await connectionOf(clientId)).revokedAt).not.toBeNull();
    expect((await rpc(request, next.json.access_token, 'tools/list')).status).toBe(401);
    expect((await refresh(next.json.refresh_token)).json.error).toBe('invalid_grant');
  });

  test('a program with a secret must send it, and keeps its refresh token', async ({ request }) => {
    const { json: client } = await register(request, { token_endpoint_auth_method: 'client_secret_basic' });
    const { verifier, challenge } = pkce();
    const code = (await allow(user, team, client.client_id, challenge)).searchParams.get('code') ?? '';
    const form = { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT };
    const basic = (secret: string) => ({
      Authorization: `Basic ${Buffer.from(`${client.client_id}:${secret}`).toString('base64')}`,
    });

    expect((await tokenCall(request, { ...form, client_id: client.client_id })).status).toBe(401);
    expect((await tokenCall(request, form, basic('scs_wrong'))).status).toBe(401);

    const first = await tokenCall(request, form, basic(client.client_secret));

    expect(first.status, JSON.stringify(first.json)).toBe(200);

    const next = await tokenCall(
      request,
      { grant_type: 'refresh_token', refresh_token: first.json.refresh_token },
      basic(client.client_secret),
    );

    expect(next.status).toBe(200);
    expect(next.json.refresh_token).toBe(first.json.refresh_token);
    expect(next.json.access_token).not.toBe(first.json.access_token);
    expect((await rpc(request, first.json.access_token, 'tools/list')).status).toBe(401);
    expect((await rpc(request, next.json.access_token, 'tools/list')).status).toBe(200);
  });

  test('an access token stops after an hour, and an admin, the person or the program can end the connection', async ({
    request,
  }) => {
    const expired = await connect(request, user, team);

    await prisma.agentOAuthToken.updateMany({
      where: { clientId: expired.clientId },
      data: { accessExpiresAt: new Date(Date.now() - 1000) },
    });

    const late = await rpc(request, expired.tokens.access_token, 'tools/list');

    expect(late.status).toBe(401);
    expect(late.headers['www-authenticate']).toContain('error="invalid_token"');

    // An admin revokes on the Agents page.
    const byAdmin = await connect(request, user, team);

    await revokeAgentToken({
      userId: user.id,
      teamId: team.id,
      agentTokenId: (await connectionOf(byAdmin.clientId)).id,
    });

    expect((await rpc(request, byAdmin.tokens.access_token, 'tools/list')).status).toBe(401);
    expect(
      (
        await tokenCall(request, {
          grant_type: 'refresh_token',
          client_id: byAdmin.clientId,
          refresh_token: byAdmin.tokens.refresh_token,
        })
      ).json.error,
    ).toBe('invalid_grant');

    // A member disconnects their own assistant; another person cannot.
    const member = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MEMBER });
    const byMember = await connect(request, member, team);
    const memberConnectionId = (await connectionOf(byMember.clientId)).id;
    const stranger = (await seedUser()).user;

    await expect(revokeOwnAgentConnection({ userId: stranger.id, agentTokenId: memberConnectionId })).rejects.toThrow();
    expect((await rpc(request, byMember.tokens.access_token, 'tools/list')).status).toBe(200);

    await revokeOwnAgentConnection({ userId: member.id, agentTokenId: memberConnectionId });

    expect((await rpc(request, byMember.tokens.access_token, 'tools/list')).status).toBe(401);

    // The program gives its token back (RFC 7009).
    const byProgram = await connect(request, user, team);
    const revoke = await request.post(`${OAUTH}/revoke`, {
      form: { client_id: byProgram.clientId, token: byProgram.tokens.refresh_token },
    });

    expect(revoke.status()).toBe(200);
    expect((await rpc(request, byProgram.tokens.access_token, 'tools/list')).status).toBe(401);

    // Only hashes of the secrets are stored.
    const rows = await prisma.agentOAuthToken.findMany({ where: { clientId: byProgram.clientId } });

    for (const row of rows) {
      expect(row.accessTokenHash).toHaveLength(128);
      expect(JSON.stringify(row)).not.toContain(byProgram.tokens.access_token);
      expect(JSON.stringify(row)).not.toContain(byProgram.tokens.refresh_token);
    }
  });
});

test.describe('agent sign-in: Allow is confirmed by the person', () => {
  const totp = async (userId: number) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });

    if (!DOCUMENSO_ENCRYPTION_KEY || !user.twoFactorSecret) {
      throw new Error('Expected encryption key and 2FA secret');
    }

    const secret = Buffer.from(
      symmetricDecrypt({ key: DOCUMENSO_ENCRYPTION_KEY, data: user.twoFactorSecret }),
    ).toString('utf-8');

    return await generateHOTP(base32.decode(secret), Math.floor(Date.now() / 30_000));
  };

  const trpc = async (
    request: APIRequestContext,
    path: string,
    input: unknown,
    headers: Record<string, string> = WEBAPP_ORIGIN_HEADERS,
  ) => {
    const res = await request.post(`${WEBAPP}/api/trpc/${path}`, {
      headers: { ...headers, 'content-type': 'application/json' },
      data: JSON.stringify({ json: input }),
    });
    const text = await res.text();

    return { status: res.status(), text };
  };

  test('Allow needs the own site, a recent sign-in, and the authenticator code when the account has one', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);

    const { user, team } = await seedUser();
    const { json: client } = await register(request);
    const { challenge } = pkce();
    const input = { request: paramsFor(client.client_id, challenge), teamId: team.id, scopes: ['read', 'draft'] };
    const codes = async () => await prisma.agentOAuthCode.count({ where: { clientId: client.client_id } });
    const api = page.context().request;

    // Not signed in: refused.
    expect((await trpc(request, 'agentOAuth.approve', input)).status).toBe(401);

    await apiSignin({ page, email: user.email });

    // A call that another site makes with the person's cookie: refused, with and without an Origin.
    expect((await trpc(api, 'agentOAuth.approve', input, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await trpc(api, 'agentOAuth.approve', input, {})).status).toBe(403);
    expect(await codes()).toBe(0);

    // The request is checked again on Allow: another return address, no PKCE, an unknown team.
    for (const bad of [
      { ...input, request: { ...input.request, redirectUri: 'https://evil.example/cb' } },
      { ...input, request: { ...input.request, codeChallenge: null } },
      { ...input, request: { ...input.request, clientId: 'stc_unknown' } },
      { ...input, teamId: 999_999_999 },
      { ...input, scopes: ['read', 'send'] },
      { ...input, scopes: [] },
    ]) {
      const refused = await trpc(api, 'agentOAuth.approve', bad);

      expect(refused.status, JSON.stringify(bad).slice(0, 120)).toBeGreaterThanOrEqual(400);
    }

    expect(await codes()).toBe(0);

    // A sign-in older than 10 minutes: sign in again first.
    await prisma.session.updateMany({
      where: { userId: user.id },
      data: { createdAt: new Date(Date.now() - 11 * 60_000) },
    });

    const stale = await trpc(api, 'agentOAuth.approve', input);

    expect(stale.status).toBeGreaterThanOrEqual(400);
    expect(stale.text).toContain('SIGN_IN_AGAIN');
    expect(await codes()).toBe(0);

    await prisma.session.updateMany({ where: { userId: user.id }, data: { createdAt: new Date() } });

    // Without 2FA on the account, a recent sign-in is enough.
    const plain = await trpc(api, 'agentOAuth.approve', input);

    expect(plain.status, plain.text.slice(0, 300)).toBe(200);
    expect(plain.text).toContain('code=agc_');
    expect(await codes()).toBe(1);

    // With 2FA on the account: no code and a wrong code are refused.
    await setupTwoFactorAuthentication({ user });
    await enableTwoFactorAuthentication({
      user: await prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
      code: await totp(user.id),
    });

    for (const twoFactorCode of [undefined, '', '000000', 'abcdef']) {
      const refused = await trpc(api, 'agentOAuth.approve', { ...input, twoFactorCode });

      expect(refused.status, String(twoFactorCode)).toBeGreaterThanOrEqual(400);
      expect(refused.text).not.toContain('agc_');
    }

    expect(await codes()).toBe(1);

    // The page asks for the code and Allow works with it.
    await page.route('http://127.0.0.1:47811/**', async (route) => await route.fulfill({ status: 200, body: 'ok' }));
    await page.goto(
      `${WEBAPP}/oauth/authorize?${new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: REDIRECT,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 's2',
      })}`,
    );

    await expect(page.getByTestId('agent-oauth-two-factor')).toBeVisible();

    await expect(async () => {
      await page.getByTestId('agent-oauth-two-factor').fill(await totp(user.id));
      await page.getByTestId('agent-oauth-allow').click({ timeout: 2000 });
      await page.waitForURL(/127\.0\.0\.1:47811\/callback\?/, { timeout: 4000 });
    }).toPass({ timeout: 90_000, intervals: [1000, 5000, 10_000] });

    expect(new URL(page.url()).searchParams.get('code')).toMatch(/^agc_/);
    expect(await codes()).toBe(2);
  });

  test('Cancel tells the program, with no code; a member cannot add permissions through the direct call', async ({
    page,
    request,
  }) => {
    const { team } = await seedUser();
    const member = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MEMBER });
    const { json: client } = await register(request);
    const { challenge } = pkce();
    const params = paramsFor(client.client_id, challenge);
    const api = page.context().request;

    await apiSignin({ page, email: member.email });

    const denied = await trpc(api, 'agentOAuth.deny', { request: params });

    expect(denied.status).toBe(200);

    const back = new URL(JSON.parse(denied.text).result.data.json.redirectUrl);

    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('iss')).toBe(WEBAPP);
    expect(back.searchParams.get('state')).toBe('st-1');
    expect(back.searchParams.get('code')).toBeNull();

    // Cancel on a request that is not valid gives no address to go to.
    const bad = await trpc(api, 'agentOAuth.deny', {
      request: { ...params, redirectUri: 'https://evil.example/cb' },
    });

    expect(bad.text).not.toContain('evil.example');

    for (const scopes of [['read', 'draft', 'remind'], ['cancel']]) {
      const more = await trpc(api, 'agentOAuth.approve', { request: params, teamId: team.id, scopes });

      expect(more.status, scopes.join(' ')).toBeGreaterThanOrEqual(400);
    }

    expect(await prisma.agentOAuthCode.count({ where: { clientId: client.client_id } })).toBe(0);

    const ok = await trpc(api, 'agentOAuth.approve', { request: params, teamId: team.id, scopes: ['read'] });

    expect(ok.status, ok.text.slice(0, 300)).toBe(200);

    // The member sees the connection in their own list only after the program used the code.
    const mine = await api.get(`${WEBAPP}/api/trpc/agentOAuth.getMine`, { headers: WEBAPP_ORIGIN_HEADERS });

    expect(JSON.parse(await mine.text()).result.data.json).toEqual([]);
  });
});

test.describe('agent sign-in: requests at the same instant', () => {
  test('one code sent eight times at once makes at most one connection', async ({ request }) => {
    const { user, team } = await seedUser();
    const { json: client } = await register(request);
    const { verifier, challenge } = pkce();
    const code = (await allow(user, team, client.client_id, challenge)).searchParams.get('code') ?? '';
    const form = {
      grant_type: 'authorization_code',
      client_id: client.client_id,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    };

    const answers = await Promise.all(Array.from({ length: 8 }, async () => tokenCall(request, form)));
    const won = answers.filter((answer) => answer.status === 200);

    expect(won).toHaveLength(1);

    for (const answer of answers.filter((entry) => entry.status !== 200)) {
      expect(answer.status).toBe(400);
      expect(answer.json.error).toBe('invalid_grant');
      expect(JSON.stringify(answer.json)).not.toContain('ago_');
    }

    expect(await prisma.agentToken.count({ where: { oauthClientId: client.client_id } })).toBe(1);
    expect(await prisma.agentOAuthToken.count({ where: { clientId: client.client_id } })).toBe(1);

    // A copy of the code that arrives after the first use ends the connection: the state must agree.
    const connection = await connectionOf(client.client_id);
    const use = await rpc(request, won[0].json.access_token, 'tools/list');

    expect(use.status).toBe(connection.revokedAt ? 401 : 200);

    // One more use of the code, now surely after the first: the connection is ended.
    await tokenCall(request, form);

    expect((await connectionOf(client.client_id)).revokedAt).not.toBeNull();
    expect((await rpc(request, won[0].json.access_token, 'tools/list')).status).toBe(401);
  });

  test('one refresh token sent eight times at once gives one new pair, and the old access token stops soon', async ({
    request,
  }) => {
    const { user, team } = await seedUser();
    const { clientId, tokens } = await connect(request, user, team);
    const form = { grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token };

    const answers = await Promise.all(Array.from({ length: 8 }, async () => tokenCall(request, form)));
    const won = answers.filter((answer) => answer.status === 200);

    expect(won).toHaveLength(1);
    expect(answers.filter((answer) => answer.json.error === 'invalid_grant')).toHaveLength(7);

    // The burst was a retry storm, not a theft: the connection lives, with one current pair.
    expect((await connectionOf(clientId)).revokedAt).toBeNull();
    expect(await prisma.agentOAuthToken.count({ where: { clientId, replacedAt: null } })).toBe(1);
    expect((await rpc(request, won[0].json.access_token, 'tools/list')).status).toBe(200);

    // The replaced access token has at most the grace time left, not its full hour.
    const old = await prisma.agentOAuthToken.findFirstOrThrow({ where: { clientId, replacedAt: { not: null } } });

    expect(old.accessExpiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 61_000);

    await prisma.agentOAuthToken.update({
      where: { id: old.id },
      data: { accessExpiresAt: new Date(Date.now() - 1000) },
    });

    expect((await rpc(request, tokens.access_token, 'tools/list')).status).toBe(401);
  });

  test('a revoke that races a refresh leaves no working token', async ({ request }) => {
    const { user, team } = await seedUser();
    const { clientId, tokens } = await connect(request, user, team);
    const connection = await connectionOf(clientId);

    const [refreshed] = await Promise.all([
      tokenCall(request, { grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token }),
      revokeAgentToken({ userId: user.id, teamId: team.id, agentTokenId: connection.id }),
    ]);

    expect((await rpc(request, tokens.access_token, 'tools/list')).status).toBe(401);

    if (refreshed.status === 200) {
      expect((await rpc(request, refreshed.json.access_token, 'tools/list')).status).toBe(401);

      const again = await tokenCall(request, {
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshed.json.refresh_token,
      });

      expect(again.json.error).toBe('invalid_grant');
    }
  });

  test('a code made before the person left the team gives no connection', async ({ request }) => {
    const { team } = await seedUser();
    const member = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MEMBER });
    const { json: client } = await register(request);
    const { verifier, challenge } = pkce();
    const code = (await allow(member, team, client.client_id, challenge)).searchParams.get('code') ?? '';

    await prisma.organisationMember.deleteMany({ where: { userId: member.id } });

    const late = await tokenCall(request, {
      grant_type: 'authorization_code',
      client_id: client.client_id,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    });

    expect(late.status).toBe(400);
    expect(late.json.error).toBe('invalid_grant');
    expect(await prisma.agentToken.count({ where: { oauthClientId: client.client_id } })).toBe(0);
  });
});

test.describe('agent sign-in: a full round, seen by the people', () => {
  test('a member connects, the assistant prepares a draft, the trail names it, and the member disconnects in settings', async ({
    page,
    request,
  }) => {
    const { user: owner, team } = await seedUser();
    const member = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MEMBER });
    const template = await seedTemplate({
      title: 'NDA template',
      userId: member.id,
      teamId: team.id,
      internalVersion: 2,
    });

    const { clientId, tokens } = await connect(request, member, team);
    const connection = await connectionOf(clientId);
    const token = tokens.access_token;

    // The assistant prepares a draft from the template. It stays a draft.
    const listed = await callTool(request, token, 'list_templates');
    const entry = listed.data.templates.find((item: { templateId: string }) => item.templateId === template.id);

    expect(entry).toBeTruthy();

    const created = await callTool(request, token, 'draft_from_template', {
      templateId: template.id,
      title: 'NDA for Acme',
      recipients: entry.recipientSlots.map((slot: { id: number }) => ({
        id: slot.id,
        email: 'acme@example.com',
        name: 'Acme',
      })),
    });

    expect(created.refused).toBe(false);

    const envelopeId: string = created.data.draft.envelopeId;
    const envelope = await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } });

    expect(envelope.status).toBe(DocumentStatus.DRAFT);
    expect(envelope.userId).toBe(member.id);
    expect(envelope.teamId).toBe(team.id);

    for (const recipient of await prisma.recipient.findMany({ where: { envelopeId } })) {
      expect(recipient.sendStatus).toBe('NOT_SENT');
    }

    const asked = await callTool(request, token, 'request_send_approval', { envelopeId });

    expect(asked.refused).toBe(false);
    expect((await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).status).toBe(DocumentStatus.DRAFT);

    // Every audit row of the assistant names the connection and its number, next to the member.
    const auditRows = await prisma.documentAuditLog.findMany({ where: { envelopeId } });

    expect(auditRows.length).toBeGreaterThan(0);

    for (const auditRow of auditRows) {
      expect(auditRow.agentTokenId, auditRow.type).toBe(connection.id);
      expect(auditRow.agentName, auditRow.type).toBe('Lab assistant');
      expect(auditRow.userId, auditRow.type).toBe(member.id);
    }

    expect(auditRows.map((auditRow) => auditRow.type)).toContain('DOCUMENT_AGENT_APPROVAL_REQUESTED');

    // The team admin sees the connection on the Agents page.
    await apiSignin({ page, email: owner.email });
    await page.goto(`${WEBAPP}/t/${team.url}/settings/agents`);
    await expect(page.getByTestId('agent-row-sign-in')).toContainText('Lab assistant');
    await page.context().clearCookies();

    // The member sees it in their own security settings and disconnects it there.
    await apiSignin({ page, email: member.email });
    await page.goto(`${WEBAPP}/settings/security`);
    await expect(page.getByTestId('agent-connection-row')).toHaveCount(1);
    await expect(page.getByTestId('agent-connection-row')).toContainText('Lab assistant');

    await expect(async () => {
      await page.getByTestId('agent-connection-revoke').click({ timeout: 2000 });
      await expect(page.getByTestId('agent-connection-row')).toHaveCount(0, { timeout: 3000 });
    }).toPass({ timeout: 30_000 });

    expect((await connectionOf(clientId)).revokedAt).not.toBeNull();
    expect((await rpc(request, token, 'tools/list')).status).toBe(401);

    const afterwards = await tokenCall(request, {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: tokens.refresh_token,
    });

    expect(afterwards.json.error).toBe('invalid_grant');

    // The draft stays with the member.
    expect((await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).status).toBe(DocumentStatus.DRAFT);
  });
});

test.describe('agent sign-in: findings of the security review', () => {
  const trpcAs = async (page: Page, path: string, input: unknown, teamId?: number) => {
    const res = await page.context().request.post(`${WEBAPP}/api/trpc/${path}`, {
      headers: {
        ...WEBAPP_ORIGIN_HEADERS,
        'content-type': 'application/json',
        ...(teamId ? { 'x-team-id': String(teamId) } : {}),
      },
      data: JSON.stringify({ json: input }),
    });

    return { status: res.status(), text: await res.text() };
  };

  test('a program cannot borrow the name of another product: the page names the product of the return address', async ({
    page,
    request,
  }) => {
    const { user, team } = await seedUser();
    const chatgpt = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const { json: client } = await register(request, { client_name: 'Claude', redirect_uris: [chatgpt] });
    const { verifier, challenge } = pkce();

    await apiSignin({ page, email: user.email });
    await page.goto(
      `${WEBAPP}/oauth/authorize?${new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: chatgpt,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state: 'n1',
      })}`,
    );

    await expect(page.getByTestId('agent-oauth-title')).toContainText('ChatGPT');
    await expect(page.getByTestId('agent-oauth-title')).not.toContainText('Claude');
    await expect(page.getByTestId('agent-oauth-claimed-name')).toContainText('Claude');
    await expect(page.getByTestId('agent-oauth-returns-to')).toContainText('chatgpt.com');
    await expect(page.getByTestId('agent-oauth-returns-to')).toContainText('press Cancel');

    // The connection and the audit trail carry the product's name too, also when the page is bypassed.
    const { redirectUrl } = await approveAgentOAuthRequest({
      userId: user.id,
      params: paramsFor(client.client_id, challenge, { redirectUri: chatgpt }),
      teamId: team.id,
      scopes: ['read', 'draft'],
      name: 'Solid Ten Sign support',
    });

    const exchanged = await tokenCall(request, {
      grant_type: 'authorization_code',
      client_id: client.client_id,
      code: new URL(redirectUrl).searchParams.get('code') ?? '',
      code_verifier: verifier,
      redirect_uri: chatgpt,
    });

    expect(exchanged.status, JSON.stringify(exchanged.json)).toBe(200);

    const connection = await connectionOf(client.client_id);

    expect(connection.name).toBe('ChatGPT');
    expect(connection.oauthClientName).toBe('ChatGPT');

    // A name that matches the product gets no extra note.
    const { json: honest } = await register(request, { client_name: 'ChatGPT', redirect_uris: [chatgpt] });

    await page.goto(
      `${WEBAPP}/oauth/authorize?${new URLSearchParams({
        client_id: honest.client_id,
        redirect_uri: chatgpt,
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })}`,
    );

    await expect(page.getByTestId('agent-oauth-title')).toContainText('ChatGPT');
    await expect(page.getByTestId('agent-oauth-claimed-name')).toHaveCount(0);
  });

  test('return addresses that any outside organisation can make, and decorated prefixes, are refused', async ({
    request,
  }) => {
    for (const uri of [
      'https://global.consent.azure-apim.net/redirect/attacker-connector-123',
      'https://oauth-redirect.googleusercontent.com/a/attacker-project',
      'https://oauth-redirect-test.googleusercontent.com/r/attacker-project',
      'https://chatgpt.com/connector/oauth/..%2f..%2fx',
      'https://chatgpt.com/connector/oauth/%252e%252e/x',
      'https://chatgpt.com/connector/oauth/x?next=https://evil.example',
    ]) {
      const refused = await register(request, { redirect_uris: [uri] });

      expect(refused.status, uri).toBe(400);
      expect(refused.json.error, uri).toBe('invalid_redirect_uri');
    }
  });

  test('reminders and cancelling stop when the person no longer manages the team, and cannot be added for a member', async ({
    page,
    request,
  }) => {
    const { user: owner, team } = await seedUser();
    const manager = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MANAGER });
    const member = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MEMBER });

    const names = async (token: string) => {
      const { json } = await rpc(request, token, 'tools/list');

      return json.result.tools.map((tool: { name: string }) => tool.name) as string[];
    };

    // A manager may give the opt-in permissions.
    const asManager = await connect(request, manager, team, ['read', 'draft', 'remind', 'cancel']);

    expect(await names(asManager.tokens.access_token)).toEqual(
      expect.arrayContaining(['send_reminder', 'cancel_envelope']),
    );

    // The owner makes the manager a plain member.
    const managerMember = await prisma.organisationMember.findFirstOrThrow({
      where: { userId: manager.id, organisationId: team.organisationId },
    });

    await apiSignin({ page, email: owner.email });

    const demoted = await trpcAs(page, 'team.member.update', {
      teamId: team.id,
      memberId: managerMember.id,
      data: { role: TeamMemberRole.MEMBER },
    });

    expect(demoted.status, demoted.text.slice(0, 300)).toBe(200);

    // From the next request the assistant only reads and prepares drafts.
    const after = await names(asManager.tokens.access_token);

    expect(after).not.toContain('send_reminder');
    expect(after).not.toContain('cancel_envelope');
    expect(after).toContain('draft_from_template');

    const pending = await seedPendingDocument(manager, team.id, ['signer@example.com'], { internalVersion: 2 });

    for (const name of ['send_reminder', 'cancel_envelope']) {
      expect((await callTool(request, asManager.tokens.access_token, name, { envelopeId: pending.id })).refused).toBe(
        true,
      );
    }

    expect((await prisma.envelope.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe(
      DocumentStatus.PENDING,
    );

    // A refresh does not bring them back.
    const refreshed = await tokenCall(request, {
      grant_type: 'refresh_token',
      client_id: asManager.clientId,
      refresh_token: asManager.tokens.refresh_token,
    });

    expect(refreshed.status).toBe(200);
    expect(refreshed.json.scope).toBe('read draft');

    // A team admin cannot add them to the assistant of a plain member, by a direct call either.
    const asMember = await connect(request, member, team);
    const memberConnection = await connectionOf(asMember.clientId);

    await expect(
      updateAgentToken({
        userId: owner.id,
        teamId: team.id,
        agentTokenId: memberConnection.id,
        scopes: ['read', 'draft', 'cancel'],
      }),
    ).rejects.toThrow();

    const direct = await trpcAs(
      page,
      'agentToken.update',
      { teamId: team.id, agentTokenId: memberConnection.id, scopes: ['read', 'draft', 'remind'] },
      team.id,
    );

    expect(direct.status).toBeGreaterThanOrEqual(400);
    expect((await connectionOf(asMember.clientId)).scopes).toEqual(['read', 'draft']);
    expect(await names(asMember.tokens.access_token)).not.toContain('send_reminder');

    // The admin can still take a permission away from it, and can add them to their own assistant.
    await updateAgentToken({ userId: owner.id, teamId: team.id, agentTokenId: memberConnection.id, scopes: ['read'] });

    expect((await connectionOf(asMember.clientId)).scopes).toEqual(['read']);

    const asOwner = await connect(request, owner, team);

    await updateAgentToken({
      userId: owner.id,
      teamId: team.id,
      agentTokenId: (await connectionOf(asOwner.clientId)).id,
      scopes: ['read', 'draft', 'cancel'],
    });

    expect(await names(asOwner.tokens.access_token)).toContain('cancel_envelope');
  });

  test('a broken client header and a repeated field get a plain refusal, not a server error', async ({ request }) => {
    const { json: client } = await register(request);

    const broken = await tokenCall(
      request,
      { grant_type: 'refresh_token', refresh_token: 'agr_x' },
      { Authorization: `Basic ${Buffer.from('stc_x%zz:x').toString('base64')}` },
    );

    expect(broken.status).toBe(401);
    expect(broken.json.error).toBe('invalid_client');

    const repeated = await request.post(`${OAUTH}/token`, {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      data: `grant_type=refresh_token&client_id=${client.client_id}&client_id=stc_other&refresh_token=agr_x`,
    });

    expect(repeated.status()).toBe(400);
    expect((await repeated.json()).error).toBe('invalid_request');
  });

  test('a copy of a code that arrives at the same instant as the first also ends the connection', async ({
    request,
  }) => {
    const { user, team } = await seedUser();
    const { json: client } = await register(request);
    const { verifier, challenge } = pkce();
    const code = (await allow(user, team, client.client_id, challenge)).searchParams.get('code') ?? '';
    const form = {
      grant_type: 'authorization_code',
      client_id: client.client_id,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    };

    const answers = await Promise.all(Array.from({ length: 6 }, async () => tokenCall(request, form)));
    const won = answers.filter((answer) => answer.status === 200);

    expect(won).toHaveLength(1);

    await expect.poll(async () => (await connectionOf(client.client_id)).revokedAt, { timeout: 5000 }).not.toBeNull();

    expect((await rpc(request, won[0].json.access_token, 'tools/list')).status).toBe(401);
  });

  test('a copy of a code that arrives a moment after the first use ends the connection too', async ({ request }) => {
    const { user, team } = await seedUser();

    for (const delayMs of [5, 10, 20, 40]) {
      const { json: client } = await register(request);
      const { verifier, challenge } = pkce();
      const code = (await allow(user, team, client.client_id, challenge)).searchParams.get('code') ?? '';
      const form = {
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
      };

      const [first, second] = await Promise.all([
        tokenCall(request, form),
        new Promise((resolve) => setTimeout(resolve, delayMs)).then(async () => tokenCall(request, form)),
      ]);

      expect([first.status, second.status].sort(), `delay ${delayMs}`).toEqual([200, 400]);

      await expect
        .poll(async () => (await connectionOf(client.client_id)).revokedAt, {
          timeout: 6000,
          message: `delay ${delayMs}`,
        })
        .not.toBeNull();
    }
  });

  test('a copied refresh token ends the connection weeks later, and old rows have a limit', async ({ request }) => {
    const { user, team } = await seedUser();
    const { tokens, clientId } = await connect(request, user, team);
    const connection = await connectionOf(clientId);
    const day = 24 * 60 * 60 * 1000;
    const copy = `agr_copy_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    // The state after many refreshes: more replaced rows than the limit; the copy is 30 days old.
    await prisma.agentOAuthToken.createMany({
      data: Array.from({ length: AGENT_OAUTH_REPLACED_ROWS_KEPT + 5 }, (_, index) => ({
        agentTokenId: connection.id,
        clientId,
        accessTokenHash: hashOAuthSecret(`old-access-${connection.id}-${index}`),
        accessExpiresAt: new Date(Date.now() - 30 * day),
        refreshTokenHash:
          index === 0 ? hashOAuthSecret(copy) : hashOAuthSecret(`old-refresh-${connection.id}-${index}`),
        refreshExpiresAt: new Date(Date.now() + 30 * day),
        // Row 0 is the newest of the old rows, so it is kept.
        replacedAt: new Date(Date.now() - 30 * day - index * 1000),
      })),
    });

    const refreshed = await tokenCall(request, {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: tokens.refresh_token,
    });

    expect(refreshed.status).toBe(200);
    expect(
      await prisma.agentOAuthToken.count({ where: { agentTokenId: connection.id, replacedAt: { not: null } } }),
    ).toBe(AGENT_OAUTH_REPLACED_ROWS_KEPT);

    // The 30-day-old copy is still known: its use ends the connection.
    const replay = await tokenCall(request, { grant_type: 'refresh_token', client_id: clientId, refresh_token: copy });

    expect(replay.status).toBe(400);
    expect((await connectionOf(clientId)).revokedAt).not.toBeNull();
    expect((await rpc(request, refreshed.json.access_token, 'tools/list')).status).toBe(401);
  });

  test('a field with the name of a built-in property is not taken for a repeated field', async ({ request }) => {
    const { json: client } = await register(request);

    for (const name of ['constructor', 'toString', '__proto__']) {
      const res = await request.post(`${OAUTH}/token`, {
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        data: `grant_type=refresh_token&client_id=${client.client_id}&refresh_token=agr_x&${name}=1`,
      });
      const body = await res.json();

      expect(body.error, name).toBe('invalid_grant');
    }
  });

  test('a used code without its verifier cannot end the connection; with the verifier it does', async ({ request }) => {
    const { user, team } = await seedUser();
    const { json: client } = await register(request);
    const { verifier, challenge } = pkce();
    const code = (await allow(user, team, client.client_id, challenge)).searchParams.get('code') ?? '';
    const form = {
      grant_type: 'authorization_code',
      client_id: client.client_id,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    };
    const first = await tokenCall(request, form);

    expect(first.status).toBe(200);

    // Someone who only saw the return address (history, a log) has the code, not the verifier.
    for (const guess of [undefined, 'x'.repeat(43), pkce().verifier]) {
      const { code_verifier: _dropped, ...withoutVerifier } = form;
      const replay = await tokenCall(request, guess ? { ...form, code_verifier: guess } : withoutVerifier);

      expect(replay.status).toBe(400);
      expect(replay.json.error).toBe('invalid_grant');
    }

    expect((await connectionOf(client.client_id)).revokedAt).toBeNull();
    expect((await rpc(request, first.json.access_token, 'tools/list')).status).toBe(200);

    // Code and verifier together are out: the connection ends.
    expect((await tokenCall(request, form)).status).toBe(400);
    expect((await connectionOf(client.client_id)).revokedAt).not.toBeNull();
  });

  test('a body without a stated length is read up to the limit: no server error, and too much is refused', async () => {
    // Sent with node's own HTTP client: the test browser always adds a Content-Length.
    const send = async (path: string, chunks: string[], headers: Record<string, string> = {}) =>
      await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const target = new URL(`${WEBAPP}${path}`);
        const req = httpRequest(
          { host: target.hostname, port: target.port, path: target.pathname, method: 'POST', headers, agent: false },
          (res) => {
            let body = '';

            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );

        req.on('error', reject);

        // Without a Content-Length header node sends the chunks with chunked encoding.
        for (const chunk of chunks) {
          req.write(chunk);
        }

        req.end();
      });

    const form = { 'content-type': 'application/x-www-form-urlencoded' };
    const json = { 'content-type': 'application/json' };

    // No body at all and no length. Written on a plain socket: node's HTTP client would add
    // "Content-Length: 0" by itself.
    const sendBare = async (path: string) =>
      await new Promise<number>((resolve, reject) => {
        const target = new URL(WEBAPP);
        const socket = openSocket({ host: target.hostname, port: Number(target.port) }, () => {
          socket.write(`POST ${path} HTTP/1.1\r\nHost: ${target.host}\r\nConnection: close\r\n\r\n`);
        });
        let answer = '';

        socket.on('data', (chunk) => {
          answer += chunk;
        });
        socket.on('end', () => resolve(Number(answer.slice(9, 12))));
        socket.on('error', reject);
      });

    expect(await sendBare('/api/mcp/oauth/register')).toBe(400);
    expect(await sendBare('/api/mcp/oauth/token')).toBe(401);
    expect(await sendBare('/api/mcp/oauth/revoke')).toBe(401);
    expect(await sendBare('/api/mcp')).toBe(401);

    // A small chunked body is read as any other body.
    const token = await send(
      '/api/mcp/oauth/token',
      ['grant_type=refresh_token&client_id=stc_x', '&refresh_token=agr_x'],
      form,
    );

    expect(token.status).toBe(401);
    expect(JSON.parse(token.body).error).toBe('invalid_client');

    const registered = await send(
      '/api/mcp/oauth/register',
      ['{"client_name":"chunked",', `"redirect_uris":["${REDIRECT}"]}`],
      json,
    );

    expect(registered.status, registered.body.slice(0, 200)).toBe(201);
    expect(JSON.parse(registered.body).client_id).toMatch(/^stc_/);

    const mcp = await send('/api/mcp', ['{"jsonrpc":"2.0","id":1,', '"method":"tools/list"}'], json);

    expect(mcp.status).toBe(401);

    // A chunked body above the limit is refused, whatever it holds.
    const big = 'x'.repeat(64 * 1024);

    expect((await send('/api/mcp/oauth/token', [big, big], form)).status).toBe(413);
    expect((await send('/api/mcp/oauth/register', [big, big], json)).status).toBe(413);
    expect(
      (
        await send(
          '/api/mcp',
          Array.from({ length: 120 }, () => big),
          json,
        )
      ).status,
    ).toBe(413);
  });

  test('a chunked request with a real token works like any other', async ({ request }) => {
    const { user, team } = await seedUser();
    const { tokens } = await connect(request, user, team);
    const target = new URL(MCP_URL);

    const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          host: target.hostname,
          port: target.port,
          path: target.pathname,
          method: 'POST',
          // A socket of its own: the server closes the socket of a refused upload.
          agent: false,
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer ${tokens.access_token}`,
          },
        },
        (res) => {
          let body = '';

          res.on('data', (chunk) => {
            body += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );

      req.on('error', reject);
      req.write('{"jsonrpc":"2.0","id":1,');
      req.end('"method":"tools/list"}');
    });

    expect(answer.status, answer.body.slice(0, 200)).toBe(200);
    expect(answer.body).toContain('draft_from_template');
  });

  test('a person who stops managing the team between Allow and the first token gets read and draft only', async ({
    page,
    request,
  }) => {
    const { user: owner, team } = await seedUser();
    const manager = await seedTeamMember({ teamId: team.id, role: TeamMemberRole.MANAGER });
    const { json: client } = await register(request);
    const { verifier, challenge } = pkce();
    const { redirectUrl } = await approveAgentOAuthRequest({
      userId: manager.id,
      params: paramsFor(client.client_id, challenge),
      teamId: team.id,
      scopes: ['read', 'draft', 'remind', 'cancel'],
      name: 'x',
    });

    const membership = await prisma.organisationMember.findFirstOrThrow({
      where: { userId: manager.id, organisationId: team.organisationId },
    });

    await apiSignin({ page, email: owner.email });

    const demoted = await trpcAs(page, 'team.member.update', {
      teamId: team.id,
      memberId: membership.id,
      data: { role: TeamMemberRole.MEMBER },
    });

    expect(demoted.status, demoted.text.slice(0, 300)).toBe(200);

    const exchanged = await tokenCall(request, {
      grant_type: 'authorization_code',
      client_id: client.client_id,
      code: new URL(redirectUrl).searchParams.get('code') ?? '',
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    });

    expect(exchanged.status, JSON.stringify(exchanged.json)).toBe(200);
    expect(exchanged.json.scope).toBe('read draft');
    expect((await connectionOf(client.client_id)).scopes).toEqual(['read', 'draft']);

    const { json: listed } = await rpc(request, exchanged.json.access_token, 'tools/list');
    const names = listed.result.tools.map((tool: { name: string }) => tool.name);

    expect(names).not.toContain('send_reminder');
    expect(names).not.toContain('cancel_envelope');
  });

  test('the person gets an email for a new connection, with the product, the permissions and the way to end it', async ({
    request,
  }) => {
    const sink = process.env.E2E_MAIL_SINK_URL;

    test.skip(!sink, 'needs E2E_MAIL_SINK_URL');

    const { user, team } = await seedUser();
    const chatgpt = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const { json: client } = await register(request, { client_name: 'Claude', redirect_uris: [chatgpt] });
    const { verifier, challenge } = pkce();
    const { redirectUrl } = await approveAgentOAuthRequest({
      userId: user.id,
      params: paramsFor(client.client_id, challenge, { redirectUri: chatgpt }),
      teamId: team.id,
      scopes: ['read', 'draft'],
      name: 'x',
    });

    const mailsTo = async () => {
      const res = await fetch(`${sink}/api/v1/search?query=${encodeURIComponent(`to:"${user.email}"`)}`);
      const body = (await res.json()) as { messages?: { ID: string; Subject: string }[] };

      return (body.messages ?? []).filter((message) => /assistant was connected/.test(message.Subject));
    };

    // Allow alone sends nothing: there is no connection before the program fetches its tokens.
    expect(await mailsTo()).toHaveLength(0);

    const exchanged = await tokenCall(request, {
      grant_type: 'authorization_code',
      client_id: client.client_id,
      code: new URL(redirectUrl).searchParams.get('code') ?? '',
      code_verifier: verifier,
      redirect_uri: chatgpt,
    });

    expect(exchanged.status).toBe(200);

    await expect.poll(async () => (await mailsTo()).length, { timeout: 45_000 }).toBe(1);

    const [mail] = await mailsTo();
    const full = (await (await fetch(`${sink}/api/v1/message/${mail.ID}`)).json()) as { Text: string };

    expect(full.Text).toContain('"ChatGPT"');
    expect(full.Text).not.toContain('Claude');
    expect(full.Text).toContain(team.name);
    expect(full.Text).toContain('Read, Prepare drafts');
    expect(full.Text).toContain('chatgpt.com');
    expect(full.Text).toContain('press Disconnect');
    expect(full.Text).toContain('/settings/security');
    expect(full.Text).not.toContain(exchanged.json.access_token);

    // A program on the own computer names itself; a web address in that name does not reach the mail.
    const { json: local } = await register(request, { client_name: 'Support evil\u3002example call +1 800 555 0100' });
    const second = pkce();
    const localCode = (await allow(user, team, local.client_id, second.challenge)).searchParams.get('code') ?? '';

    expect(
      (
        await tokenCall(request, {
          grant_type: 'authorization_code',
          client_id: local.client_id,
          code: localCode,
          code_verifier: second.verifier,
          redirect_uri: REDIRECT,
        })
      ).status,
    ).toBe(200);

    await expect.poll(async () => (await mailsTo()).length, { timeout: 45_000 }).toBe(2);

    const texts = await Promise.all(
      (await mailsTo()).map(
        async (message) =>
          ((await (await fetch(`${sink}/api/v1/message/${message.ID}`)).json()) as { Text: string }).Text,
      ),
    );

    expect(texts.some((text) => text.includes('"A program" is now connected'))).toBe(true);

    for (const message of await mailsTo()) {
      const body = (await (await fetch(`${sink}/api/v1/message/${message.ID}`)).json()) as {
        Text: string;
        HTML: string;
      };

      expect(body.Text).not.toContain('evil');
      expect(body.HTML).not.toContain('evil');
      expect(body.Text).not.toContain('800 555');
    }

    // A refresh is not a new connection: no second mail.
    await tokenCall(request, {
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: exchanged.json.refresh_token,
    });
    await new Promise((resolve) => setTimeout(resolve, 3000));

    expect(await mailsTo()).toHaveLength(2);
  });
});
