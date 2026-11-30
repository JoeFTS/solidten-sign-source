import { TeamMemberRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { AppError } from '../../errors/app-error';
import { assertTeamTransferTarget } from './assert-team-transfer-target';

const sourceTeam = { id: 1, organisationId: 'org_a' };

describe('assertTeamTransferTarget (A2-13)', () => {
  it('allows a team of the same organisation that the caller manages', () => {
    for (const role of [TeamMemberRole.ADMIN, TeamMemberRole.MANAGER]) {
      expect(() =>
        assertTeamTransferTarget({
          sourceTeam,
          transferTeam: { id: 2, organisationId: 'org_a', currentTeamRole: role },
        }),
      ).not.toThrow();
    }
  });

  it('refuses a team of another organisation, even one the caller is admin of', () => {
    expect(() =>
      assertTeamTransferTarget({
        sourceTeam,
        transferTeam: { id: 3, organisationId: 'org_b', currentTeamRole: TeamMemberRole.ADMIN },
      }),
    ).toThrow(AppError);
  });

  it('refuses a same-organisation team where the caller is only a member', () => {
    expect(() =>
      assertTeamTransferTarget({
        sourceTeam,
        transferTeam: { id: 2, organisationId: 'org_a', currentTeamRole: TeamMemberRole.MEMBER },
      }),
    ).toThrow(AppError);
  });

  it('refuses the team being deleted itself', () => {
    expect(() =>
      assertTeamTransferTarget({
        sourceTeam,
        transferTeam: { id: 1, organisationId: 'org_a', currentTeamRole: TeamMemberRole.ADMIN },
      }),
    ).toThrow(AppError);
  });
});
