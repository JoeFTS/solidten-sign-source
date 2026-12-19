import { prisma } from '@documenso/prisma';
import type { Prisma } from '@prisma/client';

import { type AgentScope, normalizeAgentScopes } from '../../constants/agent-token';
import { TEAM_MEMBER_ROLE_PERMISSIONS_MAP } from '../../constants/teams';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { logger } from '../../utils/logger';
import { buildTeamWhereQuery } from '../../utils/teams';
import { assertOrganisationRatesAndLimits } from '../rate-limit/assert-organisation-rates-and-limits';
import { hashAgentToken } from './agent-token-secret';

const LAST_USED_AT_UPDATE_INTERVAL = 60_000;

/** Permissions that only the agent of a team manager can use. */
export const MANAGER_ONLY_AGENT_SCOPES: readonly AgentScope[] = ['remind', 'cancel'];

export type VerifiedAgent = {
  agentTokenId: number;
  agentName: string;
  scopes: AgentScope[];
  teamId: number;
  teamUrl: string;
  /** The member who created the token. The agent acts with this member's access to the team. */
  user: { id: number; name: string | null; email: string };
};

/** Takes reminders and cancelling out of `scopes` unless the person manages the team now. */
export const keepScopesTheOwnerMayGive = async ({
  scopes,
  teamId,
  userId,
}: {
  scopes: AgentScope[];
  teamId: number;
  userId: number;
}): Promise<AgentScope[]> => {
  if (!scopes.some((scope) => MANAGER_ONLY_AGENT_SCOPES.includes(scope))) {
    return scopes;
  }

  const manages = await prisma.team.findFirst({
    where: buildTeamWhereQuery({ teamId, userId, roles: TEAM_MEMBER_ROLE_PERMISSIONS_MAP.MANAGE_TEAM }),
    select: { id: true },
  });

  return manages ? scopes : scopes.filter((scope) => !MANAGER_ONLY_AGENT_SCOPES.includes(scope));
};

/** One answer for every refusal, so a caller learns nothing about why a token failed. */
const refuse = () =>
  new AppError(AppErrorCode.UNAUTHORIZED, {
    message: 'Invalid agent token',
    statusCode: 401,
  });

/** What `verifyAgentTokenRecord` needs to read with an agent token row. */
export const AGENT_TOKEN_VERIFY_INCLUDE = {
  team: {
    select: {
      id: true,
      url: true,
      organisationId: true,
      organisation: { select: { organisationClaim: true } },
    },
  },
} satisfies Prisma.AgentTokenInclude;

type AgentTokenRecord = Prisma.AgentTokenGetPayload<{ include: typeof AGENT_TOKEN_VERIFY_INCLUDE }>;

/**
 * Solid Ten Sign: turns the secret of an agent token into the agent it stands for.
 *
 * Refused: an unknown, revoked or expired token; a token whose creator is disabled or is no
 * longer a member of the team. A revoke or a scope change counts from the next request,
 * because nothing is cached.
 */
export const getAgentTokenByToken = async ({ token }: { token: string }): Promise<VerifiedAgent> => {
  const agentToken = await prisma.agentToken.findUnique({
    where: { tokenHash: hashAgentToken(token) },
    include: AGENT_TOKEN_VERIFY_INCLUDE,
  });

  // A sign-in connection has no `agt_` token; its stored hash is of a value nobody knows.
  if (agentToken?.oauthClientId) {
    throw refuse();
  }

  return await verifyAgentTokenRecord(agentToken);
};

/**
 * The checks every agent credential passes, whatever its kind (an `agt_` token, or an access
 * token of a browser sign-in connection). `countUse: false` skips the usage counters, for a
 * check that is not an agent request (a token refresh).
 */
export const verifyAgentTokenRecord = async (
  agentToken: AgentTokenRecord | null,
  { countUse = true }: { countUse?: boolean } = {},
): Promise<VerifiedAgent> => {
  if (!agentToken || agentToken.revokedAt) {
    throw refuse();
  }

  if (agentToken.expiresAt && agentToken.expiresAt < new Date()) {
    throw refuse();
  }

  const user = await prisma.user.findFirst({
    where: { id: agentToken.createdByUserId },
    select: { id: true, name: true, email: true, disabled: true },
  });

  if (!user || user.disabled) {
    throw refuse();
  }

  const stillMember = await prisma.team.findFirst({
    where: buildTeamWhereQuery({ teamId: agentToken.teamId, userId: user.id }),
    select: { id: true },
  });

  if (!stillMember) {
    throw refuse();
  }

  if (countUse) {
    await assertOrganisationRatesAndLimits({
      organisationId: agentToken.team.organisationId,
      organisationClaim: agentToken.team.organisation.organisationClaim,
      type: 'api',
      count: 1,
    });

    if (!agentToken.lastUsedAt || agentToken.lastUsedAt.getTime() + LAST_USED_AT_UPDATE_INTERVAL < Date.now()) {
      void prisma.agentToken
        .updateMany({
          where: { id: agentToken.id, lastUsedAt: agentToken.lastUsedAt },
          data: { lastUsedAt: new Date() },
        })
        .catch((err) => {
          logger.warn({ msg: 'Failed to update agent token lastUsedAt', agentTokenId: agentToken.id, err });
        });
    }
  }

  // Reminders and cancelling are for an agent of a person who manages the team. The role is
  // read at each request: a person who lost it keeps an agent that reads and prepares drafts.
  const scopes = await keepScopesTheOwnerMayGive({
    scopes: normalizeAgentScopes(agentToken.scopes),
    teamId: agentToken.teamId,
    userId: user.id,
  });

  return {
    agentTokenId: agentToken.id,
    agentName: agentToken.name,
    scopes,
    teamId: agentToken.teamId,
    teamUrl: agentToken.team.url,
    user: { id: user.id, name: user.name, email: user.email },
  };
};
