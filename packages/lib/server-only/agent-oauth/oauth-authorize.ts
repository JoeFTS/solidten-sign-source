import { prisma } from '@documenso/prisma';

import {
  AGENT_OAUTH_CODE_PREFIX,
  AGENT_OAUTH_CODE_TTL_MS,
  AGENT_OAUTH_MEMBER_SCOPES,
  describeRedirectUri,
  getAgentOAuthIssuer,
  getInitialConsentScopes,
  getRedirectProductName,
  isAgentOAuthResource,
  isAllowedRedirectUri,
  isRegisteredRedirectUri,
} from '../../constants/agent-oauth';
import { normalizeAgentScopes } from '../../constants/agent-token';
import { TEAM_MEMBER_ROLE_PERMISSIONS_MAP } from '../../constants/teams';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { buildTeamWhereQuery } from '../../utils/teams';
import { cleanClientName, getAgentOAuthClient } from './oauth-clients';
import { generateOAuthSecret, isValidCodeChallenge } from './oauth-secrets';

/**
 * Solid Ten Sign: the sign-in request of an assistant, and the person's answer.
 *
 * The request arrives as the query of `/oauth/authorize`. It is checked twice with the same
 * function: when the consent page loads, and again when the person presses Allow. Nothing in
 * the request is trusted from the browser.
 */
export type AgentOAuthAuthorizeParams = {
  clientId: string | null;
  redirectUri: string | null;
  responseType: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  scope: string | null;
  state: string | null;
  resource: string | null;
};

const MAX_STATE_LENGTH = 2000;

export const readAgentOAuthAuthorizeParams = (query: URLSearchParams): AgentOAuthAuthorizeParams => ({
  clientId: query.get('client_id'),
  redirectUri: query.get('redirect_uri'),
  responseType: query.get('response_type'),
  codeChallenge: query.get('code_challenge'),
  codeChallengeMethod: query.get('code_challenge_method'),
  scope: query.get('scope'),
  state: query.get('state'),
  resource: query.get('resource'),
});

/** The return address with the answer in its query. `iss` names this server (RFC 9207). */
const buildRedirect = (redirectUri: string, state: string | null, answer: Record<string, string>) => {
  const url = new URL(redirectUri);

  for (const [key, value] of Object.entries(answer)) {
    url.searchParams.set(key, value);
  }

  if (state !== null) {
    url.searchParams.set('state', state);
  }

  url.searchParams.set('iss', getAgentOAuthIssuer());

  return url.toString();
};

export type AgentOAuthAuthorizeCheck =
  /** The request cannot be trusted enough to send anything back. The page shows the message. */
  | { status: 'invalid'; message: string }
  /** The program and its return address are good, but the request is not. The program is told. */
  | { status: 'error'; redirectUrl: string }
  | {
      status: 'ok';
      client: { id: string; name: string };
      /** The name people see: the product of the return address, else the name the program gave. */
      displayName: string;
      /** The name the program gave itself, when a known product stands behind another name. */
      claimedName: string | null;
      redirectUri: string;
      state: string | null;
      returnsTo: ReturnType<typeof describeRedirectUri>;
      initialScopes: ReturnType<typeof getInitialConsentScopes>;
    };

export const checkAgentOAuthAuthorizeRequest = async (
  params: AgentOAuthAuthorizeParams,
): Promise<AgentOAuthAuthorizeCheck> => {
  const client = await getAgentOAuthClient(params.clientId);

  if (!client) {
    return {
      status: 'invalid',
      message: 'Solid Ten Sign does not know this program. Remove the connection in the program and add it again.',
    };
  }

  const redirectUri = params.redirectUri;

  // The return address must be one the program registered, and still on the allow-list.
  if (
    !redirectUri ||
    !isRegisteredRedirectUri(redirectUri, client.redirectUris) ||
    !isAllowedRedirectUri(redirectUri)
  ) {
    return {
      status: 'invalid',
      message: 'The return address of this request is not one that the program registered. Nothing was sent.',
    };
  }

  if (params.state !== null && params.state.length > MAX_STATE_LENGTH) {
    return { status: 'invalid', message: 'The request is too long.' };
  }

  const refuse = (error: string, description: string): AgentOAuthAuthorizeCheck => ({
    status: 'error',
    redirectUrl: buildRedirect(redirectUri, params.state, { error, error_description: description }),
  });

  if (params.responseType !== 'code') {
    return refuse('unsupported_response_type', 'response_type must be "code".');
  }

  if (!isValidCodeChallenge(params.codeChallenge) || params.codeChallengeMethod !== 'S256') {
    return refuse('invalid_request', 'PKCE is required: send code_challenge with code_challenge_method=S256.');
  }

  if (params.resource !== null && !isAgentOAuthResource(params.resource)) {
    return refuse('invalid_target', 'resource must be the address of the agent endpoint of this server.');
  }

  const product = getRedirectProductName(redirectUri);

  return {
    status: 'ok',
    client: { id: client.id, name: client.name },
    displayName: product ?? client.name,
    claimedName: product && product.toLowerCase() !== client.name.toLowerCase() ? client.name : null,
    redirectUri,
    state: params.state,
    returnsTo: describeRedirectUri(redirectUri),
    initialScopes: getInitialConsentScopes(params.scope),
  };
};

/** The teams the person can connect an assistant to, and whether they manage each one. */
export const getAgentOAuthConsentTeams = async (userId: number) => {
  const [teams, managed] = await Promise.all([
    prisma.team.findMany({
      where: buildTeamWhereQuery({ teamId: undefined, userId }),
      select: { id: true, name: true, url: true },
      orderBy: { name: 'asc' },
    }),
    prisma.team.findMany({
      where: buildTeamWhereQuery({ teamId: undefined, userId, roles: TEAM_MEMBER_ROLE_PERMISSIONS_MAP.MANAGE_TEAM }),
      select: { id: true },
    }),
  ]);

  const managedIds = new Set(managed.map((team) => team.id));

  return teams.map((team) => ({ ...team, canManage: managedIds.has(team.id) }));
};

/** The person pressed Cancel. The program is told, if the request is one we would answer. */
export const denyAgentOAuthRequest = async (params: AgentOAuthAuthorizeParams): Promise<string | null> => {
  const check = await checkAgentOAuthAuthorizeRequest(params);

  if (check.status === 'invalid') {
    return null;
  }

  if (check.status === 'error') {
    return check.redirectUrl;
  }

  return buildRedirect(check.redirectUri, check.state, {
    error: 'access_denied',
    error_description: 'The person did not allow the connection.',
  });
};

export type ApproveAgentOAuthRequestOptions = {
  userId: number;
  params: AgentOAuthAuthorizeParams;
  teamId: number;
  scopes: readonly string[];
  name?: string;
};

/**
 * The person pressed Allow. Any member of the team can connect their own assistant; it then
 * acts as that member. A member who does not manage the team can give `read` and `draft`
 * only. Returns the address to send the browser to, with the one-time code.
 */
export const approveAgentOAuthRequest = async ({
  userId,
  params,
  teamId,
  scopes,
  name,
}: ApproveAgentOAuthRequestOptions): Promise<{ redirectUrl: string }> => {
  const check = await checkAgentOAuthAuthorizeRequest(params);

  if (check.status !== 'ok' || !isValidCodeChallenge(params.codeChallenge)) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'This sign-in request is not valid any more. Start the connection again in your assistant.',
    });
  }

  const team = (await getAgentOAuthConsentTeams(userId)).find((entry) => entry.id === teamId);

  if (!team) {
    throw new AppError(AppErrorCode.UNAUTHORIZED, { message: 'You are not a member of this team.' });
  }

  const granted = normalizeAgentScopes(scopes);

  if (granted.length === 0) {
    throw new AppError(AppErrorCode.INVALID_BODY, { message: 'Select at least one permission for the assistant.' });
  }

  if (!team.canManage && granted.some((scope) => !AGENT_OAUTH_MEMBER_SCOPES.includes(scope))) {
    throw new AppError(AppErrorCode.UNAUTHORIZED, {
      message: 'Only a team admin or manager can let an assistant send reminders or cancel documents.',
    });
  }

  // Housekeeping: codes are one-time and short-lived; old rows are of no use.
  await prisma.agentOAuthCode.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } });

  const code = generateOAuthSecret(AGENT_OAUTH_CODE_PREFIX);

  await prisma.agentOAuthCode.create({
    data: {
      codeHash: code.hash,
      clientId: check.client.id,
      userId,
      teamId,
      scopes: granted,
      redirectUri: check.redirectUri,
      codeChallenge: params.codeChallenge,
      // A known product keeps its own name in the audit trail; nobody can rename it.
      agentName: getRedirectProductName(check.redirectUri) ?? cleanClientName(name || check.client.name),
      expiresAt: new Date(Date.now() + AGENT_OAUTH_CODE_TTL_MS),
    },
  });

  return { redirectUrl: buildRedirect(check.redirectUri, check.state, { code: code.value }) };
};
