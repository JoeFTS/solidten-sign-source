import { getTeam } from '@documenso/lib/server-only/team/get-team';
import {
  findInvalidStoredTimeZone,
  isTimeZoneNotSet,
  repairStoredDefaultTimeZone,
} from '@documenso/lib/utils/time-zone';

import { authenticatedProcedure } from '../trpc';
import { ZGetTeamRequestSchema, ZGetTeamResponseSchema } from './get-team.types';

export const getTeamRoute = authenticatedProcedure
  //   .meta(getTeamMeta)
  .input(ZGetTeamRequestSchema)
  .output(ZGetTeamResponseSchema)
  .query(async ({ input, ctx }) => {
    const { teamReference } = input;

    ctx.logger.info({
      input: {
        teamReference,
      },
    });

    const team = await getTeam({
      teamReference,
      userId: ctx.user.id,
    });

    // Solid Ten Sign: the server decides whether the stored default zones are valid. A blank team
    // zone means "inherit", the same as null. When the team inherits, `derivedSettings` holds the
    // organisation's stored zone.
    const teamTimeZone = team.teamSettings.documentTimezone;
    const teamInherits = isTimeZoneNotSet(teamTimeZone);

    return {
      ...team,
      teamSettings: {
        ...team.teamSettings,
        documentTimezone: repairStoredDefaultTimeZone(teamTimeZone),
      },
      derivedSettings: {
        ...team.derivedSettings,
        documentTimezone: repairStoredDefaultTimeZone(team.derivedSettings.documentTimezone),
      },
      documentTimezoneInvalidStored: findInvalidStoredTimeZone(teamTimeZone),
      inheritedDocumentTimezoneInvalidStored: teamInherits
        ? findInvalidStoredTimeZone(team.derivedSettings.documentTimezone)
        : null,
    };
  });
