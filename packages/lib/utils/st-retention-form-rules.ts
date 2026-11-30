// Solid Ten Sign (A2-38 review): what the retention settings form shows to each role.
// Pure on purpose, so the rule has a unit test. The server rule stays in
// server-only/retention/retention-governance.ts; this file only mirrors it for the UI.

import { OrganisationMemberRole, TeamMemberRole } from '@prisma/client';

import { getRetentionMinimumDays } from '../server-only/retention/st-retention-rule-policy';
import type { TRetentionSettings } from './retention';

/**
 * Whether the viewer may turn on or change a rule that deletes documents.
 * Same rule as assertRetentionRuleChangeAllowed: an organisation admin, or (for a team) a team admin.
 * Everyone who can open the page may still turn a rule off.
 */
export const canSetDeletingRetentionRule = ({
  scopeType,
  teamRole,
  organisationRole,
}: {
  scopeType: 'team' | 'organisation';
  teamRole?: TeamMemberRole | null;
  organisationRole?: OrganisationMemberRole | null;
}) => organisationRole === OrganisationMemberRole.ADMIN || (scopeType === 'team' && teamRole === TeamMemberRole.ADMIN);

/** The lowest number the days input offers for this action. */
export const getRetentionDaysInputMin = (action: TRetentionSettings['action']) => getRetentionMinimumDays(action);

/**
 * The plain reason to show when the server refuses a retention save, or null for an unknown error.
 * The server's FORBIDDEN (not an admin) and INVALID_BODY (below the minimum) messages are written
 * for people, so the form shows them in place of "Please try again".
 */
export const getRetentionRefusalMessage = (error: { code: string; message?: string | null }) => {
  if ((error.code === 'FORBIDDEN' || error.code === 'INVALID_BODY') && error.message) {
    return error.message;
  }

  return null;
};
