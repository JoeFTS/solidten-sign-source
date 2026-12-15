import { prisma } from '@documenso/prisma';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { buildTeamWhereQuery, extractDerivedTeamSettings } from '../../utils/teams';
import { repairStoredDefaultTimeZone } from '../../utils/time-zone';

export type GetTeamSettingsOptions = {
  userId?: number;
  teamId: number;
};

/**
 * You must provide userId if you want to validate whether the user can access the team settings.
 */
export const getTeamSettings = async ({ userId, teamId }: GetTeamSettingsOptions) => {
  const team = await prisma.team.findFirst({
    where: userId !== undefined ? buildTeamWhereQuery({ teamId, userId }) : { id: teamId },
    include: {
      organisation: {
        include: {
          organisationGlobalSettings: true,
        },
      },
      teamGlobalSettings: true,
    },
  });

  if (!team) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Team not found',
    });
  }

  const organisationSettings = team.organisation.organisationGlobalSettings;
  const teamSettings = team.teamGlobalSettings;

  // Override branding settings if inherit is enabled.
  if (teamSettings.brandingEnabled === null) {
    teamSettings.brandingEnabled = organisationSettings.brandingEnabled;
    teamSettings.brandingLogo = organisationSettings.brandingLogo;
    teamSettings.brandingUrl = organisationSettings.brandingUrl;
    teamSettings.brandingCompanyDetails = organisationSettings.brandingCompanyDetails;
    teamSettings.brandingColors = organisationSettings.brandingColors;
    teamSettings.brandingCss = organisationSettings.brandingCss;
  }

  const derivedSettings = extractDerivedTeamSettings(organisationSettings, teamSettings);

  // Solid Ten Sign: the server decides whether the default zone is valid. Every reader of these
  // settings (new documents, the embedded editors in the browser) gets the zone in its canonical
  // spelling, null when it is not set, or Etc/UTC when the stored value is not valid (the zone its
  // stamps used anyway).
  return {
    ...derivedSettings,
    documentTimezone: repairStoredDefaultTimeZone(derivedSettings.documentTimezone),
  };
};
