import { DocumentVisibility, EnvelopeType, TeamMemberRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { buildRecipientSuggestionEnvelopeWhere } from './recipient-suggestion-access';

describe('buildRecipientSuggestionEnvelopeWhere (A2-35)', () => {
  it('limits a MEMBER to EVERYONE documents or their own, never deleted ones', () => {
    expect(buildRecipientSuggestionEnvelopeWhere({ userId: 7, teamId: 3, teamRole: TeamMemberRole.MEMBER })).toEqual({
      type: EnvelopeType.DOCUMENT,
      teamId: 3,
      deletedAt: null,
      OR: [{ userId: 7 }, { visibility: { in: [DocumentVisibility.EVERYONE] } }],
    });
  });

  it('lets an ADMIN see every visibility, still never deleted documents', () => {
    const where = buildRecipientSuggestionEnvelopeWhere({ userId: 7, teamId: 3, teamRole: TeamMemberRole.ADMIN });

    expect(where.deletedAt).toBeNull();
    expect(where.OR).toEqual([
      { userId: 7 },
      {
        visibility: {
          in: [DocumentVisibility.ADMIN, DocumentVisibility.MANAGER_AND_ABOVE, DocumentVisibility.EVERYONE],
        },
      },
    ]);
  });
});
