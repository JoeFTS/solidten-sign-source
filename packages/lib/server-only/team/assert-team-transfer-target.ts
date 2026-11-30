import type { TeamMemberRole } from '@prisma/client';

import { TEAM_MEMBER_ROLE_PERMISSIONS_MAP } from '../../constants/teams';
import { AppError, AppErrorCode } from '../../errors/app-error';

type TransferTeamRef = {
  id: number;
  organisationId: string;
};

/**
 * Solid Ten (A2-13): when a team is deleted, its documents and templates may move only to another
 * team of the SAME organisation, on which the caller holds a managing role. Anything else is refused
 * before any envelope moves.
 */
export const assertTeamTransferTarget = ({
  sourceTeam,
  transferTeam,
}: {
  sourceTeam: TransferTeamRef;
  transferTeam: TransferTeamRef & { currentTeamRole: TeamMemberRole };
}) => {
  const allowed =
    transferTeam.id !== sourceTeam.id &&
    transferTeam.organisationId === sourceTeam.organisationId &&
    TEAM_MEMBER_ROLE_PERMISSIONS_MAP.MANAGE_TEAM.some((role) => role === transferTeam.currentTeamRole);

  if (!allowed) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'Invalid transfer team ID',
    });
  }
};
