import { EnvelopeType, type Prisma, type TeamMemberRole } from '@prisma/client';

import { TEAM_DOCUMENT_VISIBILITY_MAP } from '../../constants/teams';

/**
 * Solid Ten (A2-35): recipient suggestions come only from documents the caller may see in the team
 * lists: documents of this team that are not deleted, and either the caller's own or at a visibility
 * the caller's team role may see. A MEMBER never learns the recipients of ADMIN-only or
 * manager-only documents, and nobody learns the recipients of deleted documents.
 */
export const buildRecipientSuggestionEnvelopeWhere = ({
  userId,
  teamId,
  teamRole,
}: {
  userId: number;
  teamId: number;
  teamRole: TeamMemberRole;
}): Prisma.EnvelopeWhereInput => ({
  type: EnvelopeType.DOCUMENT,
  teamId,
  deletedAt: null,
  OR: [{ userId }, { visibility: { in: TEAM_DOCUMENT_VISIBILITY_MAP[teamRole] } }],
});
