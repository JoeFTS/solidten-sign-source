import type { TRetentionSettings } from '@documenso/lib/utils/retention';
import { prisma } from '@documenso/prisma';
import { seedTeamMember } from '@documenso/prisma/seed/teams';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, test } from '@playwright/test';

import { apiSignin } from '../fixtures/authentication';
import { expectToastTextToBeVisible } from '../fixtures/generic';

// Solid Ten Sign, audit 2 review r3, fix-up f3 (A2-38 review): a manager sees what they may do
// with the retention rule, and a refused save says why.

test.describe.configure({ mode: 'parallel' });

const softDelete: TRetentionSettings = {
  enabled: true,
  action: 'SOFT_DELETE',
  days: 30,
  includeRejected: false,
  includeCancelled: false,
};

test('[AUDIT2-F3][A2-38]: a manager sees the admin-only note, cannot pick On, and a refused save says why', async ({
  page,
}) => {
  const { team } = await seedUser();
  const manager = await seedTeamMember({ teamId: team.id, role: 'MANAGER' });

  // The organisation has a soft-delete rule; the team has turned retention off.
  const organisation = await prisma.organisation.findUniqueOrThrow({ where: { id: team.organisationId } });
  await prisma.organisationGlobalSettings.update({
    where: { id: organisation.organisationGlobalSettingsId },
    data: { retentionSettings: softDelete },
  });

  const teamRow = await prisma.team.findUniqueOrThrow({ where: { id: team.id } });
  await prisma.teamGlobalSettings.update({
    where: { id: teamRow.teamGlobalSettingsId },
    data: { retentionSettings: { ...softDelete, enabled: false } },
  });

  await apiSignin({ page, email: manager.email, redirectPath: `/t/${team.url}/settings/lifecycle` });

  await expect(page.getByTestId('retention-admin-only')).toBeVisible();

  await page.getByTestId('retention-enabled-select').click();
  await expect(page.getByRole('option', { name: 'On', exact: true })).toHaveAttribute('aria-disabled', 'true');

  // Going back to "inherit" would make the organisation's soft-delete rule apply: refused, with the reason.
  await page.getByRole('option', { name: /Inherit from organi[sz]ation/ }).click();
  await page.getByTestId('retention-settings').getByRole('button', { name: /Save/ }).click();

  await expectToastTextToBeVisible(page, 'Only a team or organization admin');

  const after = await prisma.teamGlobalSettings.findUniqueOrThrow({ where: { id: teamRow.teamGlobalSettingsId } });
  expect(after.retentionSettings).toMatchObject({ enabled: false });
});
