import { DEFAULT_SOURCE_CODE_URL, NEXT_PUBLIC_ST_SOURCE_URL } from '@documenso/lib/constants/source-code';
import { prisma } from '@documenso/prisma';
import { seedCompletedDocument, seedPendingDocument } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

import { apiSignin } from '../fixtures/authentication';

/**
 * Solid Ten Sign (Joe, 2026-12-05): the source code link shows only in the Help FAQ ("Where is the
 * source code of Solid Ten Sign?"). Every other page leads to Help instead.
 */

test.describe.configure({ mode: 'parallel' });

const SOURCE_URL = NEXT_PUBLIC_ST_SOURCE_URL();

const uniqueEmail = (label: string) =>
  `source-link-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@test.documenso.com`;

const seedSigningToken = async (label: string, internalVersion: 1 | 2) => {
  const { user, team } = await seedUser();
  const document = await seedPendingDocument(user, team.id, [uniqueEmail(label)], { internalVersion });
  const recipient = await prisma.recipient.findFirstOrThrow({ where: { envelopeId: document.id } });

  return recipient.token;
};

/** Call only after something on the page is visible, so the page has rendered. */
const expectNoSourceLink = async (page: Page) => {
  await expect(page.locator(`a[href="${SOURCE_URL}"]`)).toHaveCount(0);
  await expect(page.locator(`a[href="${DEFAULT_SOURCE_CODE_URL}"]`)).toHaveCount(0);
  await expect(page.locator('a[href*="solidten-sign-source"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /source code/i })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/source code/i);
};

/** On /help: open the FAQ from the start page (no search) and check the source answer's link. */
const expectSourceLinkInFaq = async (page: Page) => {
  await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible({ timeout: 30_000 });

  await page.getByTestId('help-faq-link').click();
  await expect(page).toHaveURL(/\/help\/faq$/);

  const entry = page.getByTestId('help-faq-source-code');
  await entry.locator('summary').click();
  await expect(entry).toContainText('Where is the source code of Solid Ten Sign?');

  const link = entry.getByRole('link', { name: 'Source code' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', SOURCE_URL);
};

test('a signed-out visitor finds the source link in the Help FAQ, and nowhere on the sign-in page', async ({
  page,
}) => {
  await page.goto('/signin');

  const help = page.getByTestId('help-footer-link').first();
  await expect(help).toBeVisible({ timeout: 30_000 });
  await expect(help).toHaveAttribute('href', '/help');
  await expectNoSourceLink(page);

  await page.goto('/help');
  await expectSourceLinkInFaq(page);
});

test('a signer sees no source link on the V1 page, and reaches it through Help', async ({ page }) => {
  await page.goto(`/sign/${await seedSigningToken('v1', 1)}`);

  const help = page.getByTestId('help-footer-link').last();
  await expect(help).toBeVisible({ timeout: 30_000 });
  await expectNoSourceLink(page);

  const [popup] = await Promise.all([page.context().waitForEvent('page'), help.click()]);
  await expectSourceLinkInFaq(popup);
});

test('a signer sees no source link on the V2 page', async ({ page }) => {
  await page.goto(`/sign/${await seedSigningToken('v2', 2)}`);

  await expect(page.getByTestId('signing-help-link')).toBeVisible({ timeout: 30_000 });
  await expectNoSourceLink(page);
});

test('the completed page has the Help link and no source link', async ({ page }) => {
  const { user, team } = await seedUser();
  const document = await seedCompletedDocument(user, team.id, [uniqueEmail('done')], {
    internalVersion: 2,
    createDocumentOptions: { completedAt: new Date() },
  });
  const recipient = await prisma.recipient.findFirstOrThrow({ where: { envelopeId: document.id } });

  await page.goto(`/sign/${recipient.token}/complete`);

  await expect(page.getByTestId('help-footer-link').last()).toBeVisible({ timeout: 30_000 });
  await expectNoSourceLink(page);
});

test('the signed-in app and its account menu have Help and no source link', async ({ page }) => {
  const { user, team } = await seedUser();

  await apiSignin({ page, email: user.email, redirectPath: `/t/${team.url}/documents` });

  const help = page.getByTestId('menu-help-link');

  // The menu can take a click before the page is ready in a cold dev server: open it until it shows.
  await expect(async () => {
    if (!(await help.isVisible())) {
      await page.getByTestId('menu-switcher').click();
    }

    await expect(help).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });

  await expectNoSourceLink(page);
});

test.describe('phone width (390 px)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the V2 Actions menu of a signer has no source link', async ({ page }) => {
    await page.goto(`/sign/${await seedSigningToken('phone-v2', 2)}`);

    await page.getByRole('button', { name: 'Actions' }).tap();
    await expect(page.getByTestId('signing-help-menu-link')).toBeVisible({ timeout: 30_000 });

    await expectNoSourceLink(page);
  });
});
