import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { getEnvelopeForDirectTemplateSigning } from '@documenso/lib/server-only/envelope/get-envelope-for-direct-template-signing';
import { getTemplateByDirectLinkToken } from '@documenso/lib/server-only/template/get-template-by-direct-link-token';
import { mapSecondaryIdToTemplateId } from '@documenso/lib/utils/envelope';
import { formatDirectTemplatePath } from '@documenso/lib/utils/templates';
import { describeTimeZone } from '@documenso/lib/utils/time-zone';
import { prisma } from '@documenso/prisma';
import { seedDirectTemplate } from '@documenso/prisma/seed/templates';
import { seedTestEmail, seedUser } from '@documenso/prisma/seed/users';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { FieldType } from '@prisma/client';
import { DateTime } from 'luxon';

import { signSignaturePad } from '../fixtures/signature';

/**
 * Solid Ten Sign (12/14 time zone work, round 5, r4 L-1): on a direct-template link the date
 * preview, its tooltip and the signed document use one zone. That zone is the template zone when
 * it is set (repaired: one that is not valid gives Etc/UTC), else the team/organisation default,
 * else Etc/UTC. Before round 5 the pages used the raw template zone, so a template zone that is
 * NULL or '' previewed in Etc/UTC while the document was stamped in the team default zone.
 *
 * The browser runs in Asia/Tokyo, so the tooltip always shows (no expected zone is Tokyo).
 */

test.describe.configure({ mode: 'parallel', timeout: 180_000 });

const BASE = NEXT_PUBLIC_WEBAPP_URL();
const DATE_FORMAT = 'yyyy-MM-dd hh:mm a';
const LA = 'America/Los_Angeles';

type TCase = { templateZone: string | null; teamDefault: string | null; expected: string };

// The r4 tester's table: template zone set / not valid / '' / NULL x team default set / unset.
const CASES: TCase[] = [
  { templateZone: 'Asia/Kolkata', teamDefault: LA, expected: 'Asia/Kolkata' },
  { templateZone: 'Asia/Kolkata', teamDefault: null, expected: 'Asia/Kolkata' },
  { templateZone: 'PST', teamDefault: LA, expected: 'Etc/UTC' },
  { templateZone: 'PST', teamDefault: null, expected: 'Etc/UTC' },
  { templateZone: '', teamDefault: LA, expected: LA },
  { templateZone: '', teamDefault: null, expected: 'Etc/UTC' },
  { templateZone: null, teamDefault: LA, expected: LA },
  { templateZone: null, teamDefault: null, expected: 'Etc/UTC' },
];

const label = (c: TCase) => `template ${JSON.stringify(c.templateZone)}, team default ${JSON.stringify(c.teamDefault)}`;

/** The stamps the server can write in `zone` around now (the minute may turn during the test). */
const stampsAroundNow = (zone: string) => {
  const now = DateTime.now().setZone(zone);

  return [-1, 0, 1].map((minutes) => now.plus({ minutes }).toFormat(DATE_FORMAT));
};

const seedCase = async (c: TCase, internalVersion: 1 | 2) => {
  const { user, team } = await seedUser();

  await prisma.teamGlobalSettings.update({
    where: { id: team.teamGlobalSettingsId },
    data: { documentTimezone: c.teamDefault },
  });

  const template = await seedDirectTemplate({
    title: `tz r5 ${internalVersion} ${label(c)} ${Date.now()}`,
    userId: user.id,
    teamId: team.id,
    internalVersion,
  });

  if (!template.directLink) {
    throw new Error('no direct link');
  }

  // Written directly, as older rows (NULL), an API v2 update ('') or an old unchecked value ('PST') left them.
  await prisma.documentMeta.update({
    where: { id: template.documentMetaId },
    data: { timezone: c.templateZone, dateFormat: DATE_FORMAT },
  });

  const envelopeItem = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId: template.id } });

  const dateField = await prisma.field.create({
    data: {
      envelopeId: template.id,
      envelopeItemId: envelopeItem.id,
      recipientId: template.directLink.directTemplateRecipientId,
      type: FieldType.DATE,
      page: 1,
      positionX: 5,
      positionY: 30,
      width: 25,
      height: 4,
      customText: '',
      inserted: false,
      // Tester fix: the v2 loader validates fieldMeta and refuses null for a DATE field.
      fieldMeta: { type: 'date' },
    },
  });

  const signatureField = template.fields.find((field) => field.type === FieldType.SIGNATURE);

  if (!signatureField) {
    throw new Error('no signature field');
  }

  return { template, token: template.directLink.token, dateField, signatureField };
};

/** Click the date field, then read the stamp and the zone the tooltip names. */
const readDatePreview = async (page: Page, dateFieldId: number) => {
  const field = page.locator(`#field-${dateFieldId}`);

  await field.getByRole('button').click();
  await expect(field).toHaveAttribute('data-inserted', 'true');

  await field.hover();
  const tooltip = page.getByText(/will appear on the document as it has a timezone of/).first();
  await expect(tooltip).toBeVisible();

  const text = (await tooltip.textContent()) ?? '';
  const match = /^"(.+)" will appear on the document as it has a timezone of "(.+)"\.$/.exec(text.trim());

  if (!match) {
    throw new Error(`unexpected tooltip: ${text}`);
  }

  return { stamp: match[1], zoneLabel: match[2] };
};

test.describe('direct-template links: the date preview zone is the stamp zone', () => {
  test.use({ timezoneId: 'Asia/Tokyo' });

  for (const c of CASES) {
    test(`loaders give the stamp zone (v1 and v2 data): ${label(c)}`, async () => {
      const v1 = await seedCase(c, 1);
      const v2 = await seedCase(c, 2);

      // v1 `/d/<token>` and `/embed/direct/<token>` both load the template with this function.
      const template = await getTemplateByDirectLinkToken({ token: v1.token });
      expect(template.templateMeta.timezone).toBe(c.expected);
      expect(template.templateMeta.dateFormat).toBe(DATE_FORMAT);

      // v2 `/d/<token>` and the v2 embedded direct template load it with this function.
      const envelopeForSigning = await getEnvelopeForDirectTemplateSigning({ token: v2.token });
      expect(envelopeForSigning.envelope.documentMeta.timezone).toBe(c.expected);
      expect(envelopeForSigning.envelope.documentMeta.dateFormat).toBe(DATE_FORMAT);

      // The stored template zone is not changed.
      const stored = await prisma.documentMeta.findUniqueOrThrow({ where: { id: v1.template.documentMetaId } });
      expect(stored.timezone).toBe(c.templateZone);
    });

    test(`v1 /d/<token>: preview, tooltip and document agree: ${label(c)}`, async ({ page }) => {
      const { template, token, dateField, signatureField } = await seedCase(c, 1);

      // Tester fix: formatDirectTemplatePath already returns an absolute URL.
      await page.goto(formatDirectTemplatePath(token));
      await expect(page.getByRole('heading', { name: 'General' })).toBeVisible();
      await page.waitForTimeout(100);
      await page.getByPlaceholder('recipient@example.com').fill(seedTestEmail());
      await page.getByRole('button', { name: 'Continue' }).click();

      const preview = await readDatePreview(page, dateField.id);

      expect(preview.zoneLabel).toBe(describeTimeZone(c.expected));
      expect(stampsAroundNow(c.expected)).toContain(preview.stamp);

      await signSignaturePad(page);
      await page.locator(`#field-${signatureField.id}`).getByRole('button').click();
      await expect(page.locator(`#field-${signatureField.id}`)).toHaveAttribute('data-inserted', 'true');

      await page.getByRole('button', { name: 'Complete' }).click();
      await page.getByRole('button', { name: 'Sign' }).click();
      await page.waitForURL(/\/sign/);
      await expect(page.getByRole('heading', { name: 'Document Signed' })).toBeVisible();

      const document = await prisma.envelope.findFirstOrThrow({
        where: { templateId: mapSecondaryIdToTemplateId(template.secondaryId) },
        include: { documentMeta: true, fields: true },
      });

      // The document zone is the zone the tooltip named (unchanged server behaviour).
      expect(document.documentMeta.timezone).toBe(c.expected);

      const stampedDate = document.fields.find((field) => field.type === FieldType.DATE);
      expect(stampedDate?.inserted).toBe(true);
      expect(stampsAroundNow(c.expected)).toContain(stampedDate?.customText);
    });

    test(`v1 /embed/direct/<token>: preview and tooltip use the stamp zone: ${label(c)}`, async ({ page }) => {
      const { token, dateField } = await seedCase(c, 1);

      await page.goto(`${BASE}/embed/direct/${token}`);

      const preview = await readDatePreview(page, dateField.id);

      expect(preview.zoneLabel).toBe(describeTimeZone(c.expected));
      expect(stampsAroundNow(c.expected)).toContain(preview.stamp);
    });
  }
});
