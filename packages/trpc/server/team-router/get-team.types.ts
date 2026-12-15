import { TeamMemberRole } from '@documenso/prisma/generated/types';
import OrganisationGlobalSettingsSchema from '@documenso/prisma/generated/zod/modelSchema/OrganisationGlobalSettingsSchema';
import TeamGlobalSettingsSchema from '@documenso/prisma/generated/zod/modelSchema/TeamGlobalSettingsSchema';
import TeamSchema from '@documenso/prisma/generated/zod/modelSchema/TeamSchema';
import { z } from 'zod';

// export const getTeamMeta: TrpcOpenApiMeta = {
//   openapi: {
//     method: 'GET',
//     path: '/team/{teamReference}',
//     summary: 'Get team',
//     description: 'Get a team by ID or URL',
//     tags: ['team'],
//   },
// };

export const ZGetTeamRequestSchema = z.object({
  teamReference: z.union([z.string(), z.number()]),
});

export const ZGetTeamResponseSchema = TeamSchema.pick({
  id: true,
  name: true,
  url: true,
  createdAt: true,
  avatarImageId: true,
  organisationId: true,
}).extend({
  currentTeamRole: z.nativeEnum(TeamMemberRole),
  teamSettings: TeamGlobalSettingsSchema.omit({
    id: true,
  }),
  derivedSettings: OrganisationGlobalSettingsSchema.omit({
    id: true,
  }),
  /**
   * Solid Ten Sign: the team's own stored default time zone when it is set and not valid (the server
   * decides), else null. `teamSettings.documentTimezone` then holds Etc/UTC.
   */
  documentTimezoneInvalidStored: z.string().nullable(),
  /** The organisation's stored default zone when the team inherits it and it is not valid. */
  inheritedDocumentTimezoneInvalidStored: z.string().nullable(),
});

export type TGetTeamResponse = z.infer<typeof ZGetTeamResponseSchema>;
