import { prisma } from '@documenso/prisma';
import type { TeamMemberRole, Webhook } from '@prisma/client';

import { TEAM_MEMBER_ROLE_PERMISSIONS_MAP } from '../../constants/teams';

/**
 * Solid Ten (A2-14): a webhook delivers team data only while the person who created it may still
 * manage the team. A creator who was removed from the team or the organisation, moved to a group
 * without a managing role, downgraded to MEMBER, or whose account was disabled, gets nothing more.
 *
 * The rule is checked when a webhook is selected and again when each delivery runs (first try,
 * retry sweep, resend, test event), so no removal path can be missed. Zapier subscriptions are
 * Webhook rows too and follow the same rule.
 */
export const webhookCreatorMayReceive = ({
  creatorDisabled,
  creatorTeamRoles,
}: {
  creatorDisabled: boolean;
  /** The creator's team roles in the webhook's team, one per team group they are in. */
  creatorTeamRoles: readonly TeamMemberRole[];
}) => {
  if (creatorDisabled) {
    return false;
  }

  const manageRoles: readonly TeamMemberRole[] = TEAM_MEMBER_ROLE_PERMISSIONS_MAP.MANAGE_TEAM;

  return creatorTeamRoles.some((role) => manageRoles.includes(role));
};

export const isWebhookCreatorStillAllowed = async (webhook: Pick<Webhook, 'userId' | 'teamId'>) => {
  const [creator, teamGroups] = await Promise.all([
    prisma.user.findUnique({
      where: { id: webhook.userId },
      select: { disabled: true },
    }),
    prisma.teamGroup.findMany({
      where: {
        teamId: webhook.teamId,
        organisationGroup: {
          organisationGroupMembers: {
            some: {
              organisationMember: {
                userId: webhook.userId,
              },
            },
          },
        },
      },
      select: { teamRole: true },
    }),
  ]);

  return webhookCreatorMayReceive({
    creatorDisabled: creator?.disabled ?? true,
    creatorTeamRoles: teamGroups.map((group) => group.teamRole),
  });
};
