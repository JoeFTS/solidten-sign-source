import { randomUUID } from 'node:crypto';

import { prisma } from '@documenso/prisma';
import type { AgentOAuthClient } from '@prisma/client';

import {
  AGENT_OAUTH_ACCESS_TOKEN_PREFIX,
  AGENT_OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  AGENT_OAUTH_REFRESH_REUSE_GRACE_MS,
  AGENT_OAUTH_REFRESH_TOKEN_PREFIX,
  AGENT_OAUTH_REFRESH_TOKEN_TTL_MS,
  AGENT_OAUTH_REPLACED_ROWS_KEPT,
  describeRedirectUri,
  getRedirectProductName,
  isAgentOAuthResource,
  shouldRotateRefreshToken,
} from '../../constants/agent-oauth';
import { normalizeAgentScopes } from '../../constants/agent-token';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { jobs } from '../../jobs/client';
import { logger } from '../../utils/logger';
import { buildTeamWhereQuery } from '../../utils/teams';
import {
  AGENT_TOKEN_VERIFY_INCLUDE,
  keepScopesTheOwnerMayGive,
  type VerifiedAgent,
  verifyAgentTokenRecord,
} from '../agent-token/get-agent-token-by-token';
import { AgentOAuthError } from './oauth-error';
import { generateOAuthSecret, hashOAuthSecret, verifyPkceS256 } from './oauth-secrets';

/**
 * Solid Ten Sign: the tokens of a browser sign-in connection.
 *
 * A connection is an `AgentToken` row (with `oauthClientId` set), so it has the same team,
 * permissions, audit name and Revoke button as an agent made with "Add agent". Its secrets
 * live in `AgentOAuthToken`: an access token for one hour and a refresh token. The refresh
 * token is replaced at each use, except where `shouldRotateRefreshToken` says to keep it. Revoking the `AgentToken` row ends every token of the connection at once,
 * because each request reads that row.
 */
const invalidGrant = (description: string) => new AgentOAuthError('invalid_grant', description);

const revokeConnection = async (agentTokenId: number, reason: string) => {
  const { count } = await prisma.agentToken.updateMany({
    where: { id: agentTokenId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  if (count > 0) {
    logger.warn({ msg: 'Agent sign-in connection revoked', event: 'AGENT_OAUTH_REVOKED', agentTokenId, reason });
  }
};

const issueTokens = (agentTokenId: number, clientId: string) => {
  const access = generateOAuthSecret(AGENT_OAUTH_ACCESS_TOKEN_PREFIX);
  const refresh = generateOAuthSecret(AGENT_OAUTH_REFRESH_TOKEN_PREFIX);

  return {
    access,
    refresh,
    data: {
      agentTokenId,
      clientId,
      accessTokenHash: access.hash,
      accessExpiresAt: new Date(Date.now() + AGENT_OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000),
      refreshTokenHash: refresh.hash,
      refreshExpiresAt: new Date(Date.now() + AGENT_OAUTH_REFRESH_TOKEN_TTL_MS),
    },
  };
};

const toTokenResponse = (access: string, refresh: string, scopes: readonly string[]) => ({
  access_token: access,
  token_type: 'Bearer' as const,
  expires_in: AGENT_OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  refresh_token: refresh,
  scope: scopes.join(' '),
});

export type ExchangeAgentOAuthCodeOptions = {
  client: AgentOAuthClient;
  code: string | null | undefined;
  codeVerifier: string | null | undefined;
  redirectUri: string | null | undefined;
  resource: string | null | undefined;
};

/**
 * Ends the connection that the first use of a code made. The first use claims the code and
 * stores the connection in one transaction, so a second use sees either nothing or both.
 */
const endConnectionOfUsedCode = async (codeId: string) => {
  const used = await prisma.agentOAuthCode.findUnique({ where: { id: codeId }, select: { agentTokenId: true } });

  if (used?.agentTokenId) {
    await revokeConnection(used.agentTokenId, 'authorization code used twice');
  }
};

/** Turns the one-time code from the consent page into a connection and its first tokens. */
export const exchangeAgentOAuthCode = async ({
  client,
  code,
  codeVerifier,
  redirectUri,
  resource,
}: ExchangeAgentOAuthCodeOptions) => {
  if (!code || code.length > 200) {
    throw invalidGrant('The code is missing.');
  }

  const row = await prisma.agentOAuthCode.findUnique({ where: { codeHash: hashOAuthSecret(code) } });

  if (!row || row.clientId !== client.id) {
    throw invalidGrant('The code is not valid.');
  }

  if (row.usedAt) {
    // A code is used once. A second use by a caller that also has the verifier means both
    // leaked: end what the first use made. Without the verifier the code alone is of no use,
    // and a person who only saw the return address must not be able to end the connection.
    if (verifyPkceS256(codeVerifier, row.codeChallenge)) {
      await endConnectionOfUsedCode(row.id);
    }

    throw invalidGrant('The code was used before.');
  }

  if (row.expiresAt < new Date()) {
    throw invalidGrant('The code is too old. Start the connection again.');
  }

  if (redirectUri !== null && redirectUri !== undefined && redirectUri !== row.redirectUri) {
    throw invalidGrant('redirect_uri is not the one of the sign-in request.');
  }

  if (!verifyPkceS256(codeVerifier, row.codeChallenge)) {
    throw invalidGrant('code_verifier does not match the code_challenge of the sign-in request.');
  }

  if (resource && !isAgentOAuthResource(resource)) {
    throw new AgentOAuthError('invalid_target', 'resource must be the address of the agent endpoint of this server.');
  }

  // The person may have left the team or been disabled since they pressed Allow.
  const [user, stillMember] = await Promise.all([
    prisma.user.findFirst({ where: { id: row.userId }, select: { id: true, disabled: true } }),
    prisma.team.findFirst({
      where: buildTeamWhereQuery({ teamId: row.teamId, userId: row.userId }),
      select: { id: true },
    }),
  ]);

  if (!user || user.disabled || !stillMember) {
    throw invalidGrant('The person who allowed this connection can no longer use this team.');
  }

  // The person may have stopped managing the team since they pressed Allow.
  const scopes = await keepScopesTheOwnerMayGive({
    scopes: normalizeAgentScopes(row.scopes),
    teamId: row.teamId,
    userId: row.userId,
  });

  const result = await prisma
    .$transaction(async (tx) => {
      // Claim the code and store the connection together. A second request with the same code
      // waits here for the first, then finds the code used and the connection stored.
      const claimed = await tx.agentOAuthCode.updateMany({
        where: { id: row.id, usedAt: null },
        data: { usedAt: new Date() },
      });

      if (claimed.count !== 1) {
        return null;
      }

      const connection = await tx.agentToken.create({
        data: {
          name: row.agentName,
          // A connection has no agent token of its own. This value is the hash of nothing a
          // caller can know, so the row can never be reached as an `agt_` token.
          tokenHash: hashOAuthSecret(`oauth-connection:${randomUUID()}:${randomUUID()}`),
          tokenPrefix: 'sign-in',
          scopes,
          teamId: row.teamId,
          createdByUserId: row.userId,
          oauthClientId: client.id,
          oauthClientName: getRedirectProductName(row.redirectUri) ?? client.name,
        },
      });

      const tokens = await issueTokens(connection.id, client.id);

      await tx.agentOAuthToken.create({ data: tokens.data });
      await tx.agentOAuthCode.update({ where: { id: row.id }, data: { agentTokenId: connection.id } });
      await tx.agentOAuthClient.update({ where: { id: client.id }, data: { lastUsedAt: new Date() } });

      return { connection, tokens };
    })
    .catch(async (err) => {
      // This request did not finish (a wait that was too long). If another request with the same
      // code did, the code was used twice all the same: end that connection.
      await endConnectionOfUsedCode(row.id).catch(() => undefined);

      throw err;
    });

  if (!result) {
    await endConnectionOfUsedCode(row.id);

    throw invalidGrant('The code was used before.');
  }

  logger.info({
    msg: 'Agent sign-in connection created',
    event: 'AGENT_OAUTH_CONNECTED',
    agentTokenId: result.connection.id,
    userId: row.userId,
    teamId: row.teamId,
    clientId: client.id,
    scopes,
  });

  // Tell the person by email, with the way to end it. A failure here must not undo the connection.
  const returnsTo = describeRedirectUri(row.redirectUri);

  await jobs
    .triggerJob({
      name: 'send.solidten.agent-connected.email',
      payload: { agentTokenId: result.connection.id, returnHost: returnsTo.kind === 'site' ? returnsTo.host : null },
    })
    .catch((err) => {
      logger.warn({ msg: 'Could not queue the assistant-connected email', agentTokenId: result.connection.id, err });
    });

  return toTokenResponse(result.tokens.access.value, result.tokens.refresh.value, scopes);
};

/** Replaces a refresh token by a new pair. The old refresh token stops working. */
export const refreshAgentOAuthToken = async ({
  client,
  refreshToken,
}: {
  client: AgentOAuthClient;
  refreshToken: string | null | undefined;
}) => {
  if (!refreshToken || refreshToken.length > 200) {
    throw invalidGrant('The refresh token is missing.');
  }

  const row = await prisma.agentOAuthToken.findUnique({
    where: { refreshTokenHash: hashOAuthSecret(refreshToken) },
    include: { agentToken: { include: AGENT_TOKEN_VERIFY_INCLUDE } },
  });

  if (!row || row.clientId !== client.id) {
    throw invalidGrant('The refresh token is not valid. Connect again.');
  }

  if (row.replacedAt) {
    if (row.replacedAt.getTime() + AGENT_OAUTH_REFRESH_REUSE_GRACE_MS < Date.now()) {
      await revokeConnection(row.agentTokenId, 'refresh token used twice');
    }

    throw invalidGrant('The refresh token was used before. Connect again.');
  }

  if (row.refreshExpiresAt < new Date()) {
    throw invalidGrant('The connection was not used for too long. Connect again.');
  }

  let agent: VerifiedAgent;

  try {
    // Revoked, or the person behind it is disabled or left the team: no new tokens.
    agent = await verifyAgentTokenRecord(row.agentToken, { countUse: false });
  } catch {
    throw invalidGrant('The connection was ended. Connect again.');
  }

  if (!shouldRotateRefreshToken(client)) {
    // The refresh token stays; the program gets a new access token and more time.
    const next = await issueTokens(row.agentTokenId, client.id);

    const kept = await prisma.agentOAuthToken.updateMany({
      where: { id: row.id, replacedAt: null },
      data: {
        accessTokenHash: next.data.accessTokenHash,
        accessExpiresAt: next.data.accessExpiresAt,
        refreshExpiresAt: next.data.refreshExpiresAt,
      },
    });

    if (kept.count !== 1) {
      throw invalidGrant('The refresh token is not valid. Connect again.');
    }

    return toTokenResponse(next.access.value, refreshToken, agent.scopes);
  }

  // The replaced access token keeps only the grace time, for requests that are on the wire.
  const replacedAt = new Date();
  const oldAccessEnds = new Date(
    Math.min(row.accessExpiresAt.getTime(), replacedAt.getTime() + AGENT_OAUTH_REFRESH_REUSE_GRACE_MS),
  );

  const tokens = issueTokens(row.agentTokenId, client.id);

  // The old token is replaced and the new pair is stored together, or neither happens.
  const isReplaced = await prisma.$transaction(async (tx) => {
    const claimed = await tx.agentOAuthToken.updateMany({
      where: { id: row.id, replacedAt: null },
      data: { replacedAt, accessExpiresAt: oldAccessEnds },
    });

    if (claimed.count !== 1) {
      return false;
    }

    await tx.agentOAuthToken.create({ data: tokens.data });

    return true;
  });

  if (!isReplaced) {
    throw invalidGrant('The refresh token was used before. Connect again.');
  }

  // Housekeeping: rows of this connection whose refresh token is past its time. A replaced
  // row is kept until then, so that a copy used weeks later still ends the connection; only
  // the newest AGENT_OAUTH_REPLACED_ROWS_KEPT are kept, so the table cannot grow without end.
  const [oldestKept] = await prisma.agentOAuthToken.findMany({
    where: { agentTokenId: row.agentTokenId, replacedAt: { not: null } },
    orderBy: { replacedAt: 'desc' },
    skip: AGENT_OAUTH_REPLACED_ROWS_KEPT - 1,
    take: 1,
    select: { replacedAt: true },
  });

  await prisma.agentOAuthToken.deleteMany({
    where: {
      agentTokenId: row.agentTokenId,
      OR: [
        { refreshExpiresAt: { lt: new Date() } },
        ...(oldestKept?.replacedAt ? [{ replacedAt: { lt: oldestKept.replacedAt } }] : []),
      ],
    },
  });

  return toTokenResponse(tokens.access.value, tokens.refresh.value, agent.scopes);
};

/** RFC 7009: the program gives a token back. The whole connection ends. */
export const revokeAgentOAuthToken = async ({
  client,
  token,
}: {
  client: AgentOAuthClient;
  token: string | null | undefined;
}) => {
  if (!token || token.length > 200) {
    return;
  }

  const hash = hashOAuthSecret(token);

  const row = await prisma.agentOAuthToken.findFirst({
    where: { clientId: client.id, OR: [{ accessTokenHash: hash }, { refreshTokenHash: hash }] },
    select: { agentTokenId: true },
  });

  if (row) {
    await revokeConnection(row.agentTokenId, 'revoked by the program');
  }
};

/** Turns an access token of a connection into the agent it stands for. */
export const getAgentByOAuthAccessToken = async ({ token }: { token: string }): Promise<VerifiedAgent> => {
  const row = await prisma.agentOAuthToken.findUnique({
    where: { accessTokenHash: hashOAuthSecret(token) },
    include: { agentToken: { include: AGENT_TOKEN_VERIFY_INCLUDE } },
  });

  if (!row || row.accessExpiresAt < new Date()) {
    throw new AppError(AppErrorCode.UNAUTHORIZED, { message: 'Invalid agent token', statusCode: 401 });
  }

  return await verifyAgentTokenRecord(row.agentToken);
};

/** A person's own connections (in every team), for their security settings. */
export const getOwnAgentConnections = async ({ userId }: { userId: number }) => {
  const connections = await prisma.agentToken.findMany({
    where: { createdByUserId: userId, oauthClientId: { not: null }, revokedAt: null },
    select: {
      id: true,
      name: true,
      scopes: true,
      createdAt: true,
      lastUsedAt: true,
      oauthClientName: true,
      team: { select: { name: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  return connections.map(({ team, scopes, ...connection }) => ({
    ...connection,
    scopes: normalizeAgentScopes(scopes),
    teamName: team.name,
  }));
};

/** A person ends a connection they made themselves. No team right is needed for that. */
export const revokeOwnAgentConnection = async ({ userId, agentTokenId }: { userId: number; agentTokenId: number }) => {
  const { count } = await prisma.agentToken.updateMany({
    where: { id: agentTokenId, createdByUserId: userId, oauthClientId: { not: null }, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  if (count === 0) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Connection not found' });
  }
};
