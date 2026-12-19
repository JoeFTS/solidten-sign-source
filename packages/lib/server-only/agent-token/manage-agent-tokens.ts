import { prisma } from '@documenso/prisma';
import { DateTime, type Duration } from 'luxon';

import { type AgentScope, DEFAULT_AGENT_SCOPES, normalizeAgentScopes } from '../../constants/agent-token';
import { TEAM_MEMBER_ROLE_PERMISSIONS_MAP } from '../../constants/teams';
import { ONE_MONTH, ONE_WEEK, ONE_YEAR, SIX_MONTHS, THREE_MONTHS } from '../../constants/time';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { buildTeamWhereQuery } from '../../utils/teams';
import { generateAgentTokenSecret } from './agent-token-secret';

/**
 * Solid Ten Sign: the owner's side of agent tokens (create, list, change, revoke).
 *
 * Only a member who may manage the team can do any of this. A token belongs to one team and
 * acts as the member who created it, so every agent action has an accountable person.
 */
export const AGENT_TOKEN_EXPIRY_OPTIONS = {
  ONE_WEEK,
  ONE_MONTH,
  THREE_MONTHS,
  SIX_MONTHS,
  ONE_YEAR,
} as const satisfies Record<string, number | Duration>;

export type AgentTokenExpiry = keyof typeof AGENT_TOKEN_EXPIRY_OPTIONS;

export const isAgentTokenExpiry = (value: unknown): value is AgentTokenExpiry =>
  typeof value === 'string' && Object.hasOwn(AGENT_TOKEN_EXPIRY_OPTIONS, value);

const assertMayManageTeam = async ({ userId, teamId }: { userId: number; teamId: number }) => {
  const team = await prisma.team.findFirst({
    where: buildTeamWhereQuery({
      teamId,
      userId,
      roles: TEAM_MEMBER_ROLE_PERMISSIONS_MAP.MANAGE_TEAM,
    }),
    select: { id: true },
  });

  if (!team) {
    throw new AppError(AppErrorCode.UNAUTHORIZED, {
      message: 'You do not have permission to manage agents for this team',
    });
  }
};

/** The scopes to store. At least one; unknown values are dropped. */
const resolveScopes = (scopes: readonly string[] | undefined): AgentScope[] => {
  const resolved = scopes === undefined ? [...DEFAULT_AGENT_SCOPES] : normalizeAgentScopes(scopes);

  if (resolved.length === 0) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: 'Select at least one permission for the agent',
    });
  }

  return resolved;
};

export type CreateAgentTokenOptions = {
  userId: number;
  teamId: number;
  name: string;
  scopes?: readonly string[];
  expiresIn: AgentTokenExpiry | null;
};

export const createAgentToken = async ({ userId, teamId, name, scopes, expiresIn }: CreateAgentTokenOptions) => {
  await assertMayManageTeam({ userId, teamId });

  const { token, tokenHash, tokenPrefix } = generateAgentTokenSecret();

  const expiresAt = expiresIn ? DateTime.now().plus(AGENT_TOKEN_EXPIRY_OPTIONS[expiresIn]).toJSDate() : null;

  const created = await prisma.agentToken.create({
    data: {
      name,
      tokenHash,
      tokenPrefix,
      scopes: resolveScopes(scopes),
      teamId,
      createdByUserId: userId,
      expiresAt,
    },
  });

  // The only time the token itself leaves the server.
  return { id: created.id, token };
};

export const getAgentTokens = async ({ userId, teamId }: { userId: number; teamId: number }) => {
  await assertMayManageTeam({ userId, teamId });

  const tokens = await prisma.agentToken.findMany({
    where: { teamId },
    select: {
      id: true,
      name: true,
      tokenPrefix: true,
      scopes: true,
      createdByUserId: true,
      createdAt: true,
      expiresAt: true,
      lastUsedAt: true,
      revokedAt: true,
      oauthClientName: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  const creators = await prisma.user.findMany({
    where: { id: { in: [...new Set(tokens.map((token) => token.createdByUserId))] } },
    select: { id: true, name: true, email: true },
  });

  return tokens.map((token) => {
    const creator = creators.find((user) => user.id === token.createdByUserId);

    return {
      ...token,
      scopes: normalizeAgentScopes(token.scopes),
      createdByName: creator?.name || creator?.email || null,
    };
  });
};

export type UpdateAgentTokenOptions = {
  userId: number;
  teamId: number;
  agentTokenId: number;
  name?: string;
  scopes?: readonly string[];
};

export const updateAgentToken = async ({ userId, teamId, agentTokenId, name, scopes }: UpdateAgentTokenOptions) => {
  await assertMayManageTeam({ userId, teamId });

  // An agent acts as the person who made it. Reminders and cancelling are for the agent of a
  // person who manages the team, so nobody can add them to the agent of a plain member.
  if (scopes !== undefined && resolveScopes(scopes).some((scope) => scope === 'remind' || scope === 'cancel')) {
    const agent = await prisma.agentToken.findFirst({
      where: { id: agentTokenId, teamId, revokedAt: null },
      select: { createdByUserId: true },
    });

    const ownerManages =
      agent &&
      (await prisma.team.findFirst({
        where: buildTeamWhereQuery({
          teamId,
          userId: agent.createdByUserId,
          roles: TEAM_MEMBER_ROLE_PERMISSIONS_MAP.MANAGE_TEAM,
        }),
        select: { id: true },
      }));

    if (agent && !ownerManages) {
      throw new AppError(AppErrorCode.UNAUTHORIZED, {
        message:
          'This agent acts for a person who does not manage the team. It cannot send reminders or cancel documents.',
      });
    }
  }

  const { count } = await prisma.agentToken.updateMany({
    // A revoked token stays revoked and unchanged.
    where: { id: agentTokenId, teamId, revokedAt: null },
    data: {
      name,
      scopes: scopes === undefined ? undefined : resolveScopes(scopes),
    },
  });

  if (count === 0) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Agent not found' });
  }
};

export const revokeAgentToken = async ({
  userId,
  teamId,
  agentTokenId,
}: {
  userId: number;
  teamId: number;
  agentTokenId: number;
}) => {
  await assertMayManageTeam({ userId, teamId });

  const token = await prisma.agentToken.findFirst({ where: { id: agentTokenId, teamId }, select: { id: true } });

  if (!token) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Agent not found' });
  }

  // The row is kept: audit log rows name the token id, and the list shows it as revoked.
  await prisma.agentToken.updateMany({
    where: { id: agentTokenId, teamId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
};
