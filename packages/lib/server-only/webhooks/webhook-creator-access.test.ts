import { TeamMemberRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { webhookCreatorMayReceive } from './webhook-creator-access';

describe('webhookCreatorMayReceive (A2-14)', () => {
  it('delivers while the creator is an ADMIN or MANAGER of the team', () => {
    expect(webhookCreatorMayReceive({ creatorDisabled: false, creatorTeamRoles: [TeamMemberRole.ADMIN] })).toBe(true);
    expect(webhookCreatorMayReceive({ creatorDisabled: false, creatorTeamRoles: [TeamMemberRole.MANAGER] })).toBe(true);
    expect(
      webhookCreatorMayReceive({
        creatorDisabled: false,
        creatorTeamRoles: [TeamMemberRole.MEMBER, TeamMemberRole.MANAGER],
      }),
    ).toBe(true);
  });

  it('stops when the creator left the team or the organisation', () => {
    expect(webhookCreatorMayReceive({ creatorDisabled: false, creatorTeamRoles: [] })).toBe(false);
  });

  it('stops when the creator was downgraded to MEMBER', () => {
    expect(webhookCreatorMayReceive({ creatorDisabled: false, creatorTeamRoles: [TeamMemberRole.MEMBER] })).toBe(false);
  });

  it('stops when the creator account is disabled', () => {
    expect(webhookCreatorMayReceive({ creatorDisabled: true, creatorTeamRoles: [TeamMemberRole.ADMIN] })).toBe(false);
  });
});
