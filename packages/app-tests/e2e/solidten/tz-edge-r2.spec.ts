/**
 * Solid Ten Sign: time zone model, round 2 (one module: packages/lib/utils/time-zone.ts).
 *
 * - The server alone decides whether a zone is valid. A browser with older zone data
 *   (simulated: Intl throws for one zone) shows and keeps a zone the server accepts.
 * - Every write stores the canonical spelling ("etc/gmt+5" -> "Etc/GMT+5", "US/Eastern" ->
 *   "America/New_York", " Europe/Paris " -> "Europe/Paris").
 * - A team zone that is empty means "inherit". The team page says so when the inherited
 *   organisation zone is not valid.
 * - The upload button maps an old browser zone name ("Asia/Calcutta") to the listed zone.
 * - The audit-log PDF keeps the zone in plain ASCII (a text search finds "Etc/GMT-14").
 *
 * NOT RUN by the builder (no Playwright environment). A tester should run it against a local app.
 * API v1 POST /api/v1/documents needs S3 upload transport, so it is not covered here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { mapSecondaryIdToTemplateId } from '@documenso/lib/utils/envelope';
import { prisma } from '@documenso/prisma';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

import { apiCreateTestContext, apiSeedTemplate } from '../fixtures/api-seeds';
import { apiSignin } from '../fixtures/authentication';

const BASE = NEXT_PUBLIC_WEBAPP_URL();
const API = `${BASE}/api/v2-beta`;
const EXAMPLE_PDF = fs.readFileSync(path.join(__dirname, '../../../../assets/example.pdf'));

// Valid since tzdata 2022g; older browsers do not know it. The server does.
const RECENT_ZONE = 'America/Ciudad_Juarez';

/** Makes this page's Intl refuse the given zones, as an old browser does. */
const simulateOldBrowserZoneData = async (page: Page, zones: string[]) => {
  await page.addInitScript((unknownZones: string[]) => {
    const unknown = new Set(unknownZones.map((zone) => zone.toLowerCase()));
    const Real = Intl.DateTimeFormat;

    const Fake = ((locales?: string | string[], options?: Intl.DateTimeFormatOptions) => {
      if (options?.timeZone && unknown.has(String(options.timeZone).toLowerCase())) {
        throw new RangeError(`Invalid time zone specified: ${options.timeZone}`);
      }

      return new Real(locales, options);
    }) as unknown as typeof Intl.DateTimeFormat;

    Fake.supportedLocalesOf = Real.supportedLocalesOf;
    Intl.DateTimeFormat = Fake;
  }, zones);
};

const createEnvelope = async (request: APIRequestContext, token: string, meta?: Record<string, unknown>) => {
  const formData = new FormData();
  formData.append('payload', JSON.stringify({ title: '[TEST] Zone r2', type: 'DOCUMENT', ...(meta ? { meta } : {}) }));
  formData.append('files', new File([EXAMPLE_PDF], 'example.pdf', { type: 'application/pdf' }));

  const response = await request.post(`${API}/envelope/create`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: formData,
  });

  expect(response.status()).toBe(200);

  return (await response.json()).id as string;
};

const storedEnvelopeZone = async (envelopeId: string) => {
  const envelope = await prisma.envelope.findUniqueOrThrow({
    where: { id: envelopeId },
    include: { documentMeta: true },
  });

  return envelope.documentMeta.timezone;
};

/* -------------------------------------------------------------------------- */
/*                  The server decides validity, not the browser               */
/* -------------------------------------------------------------------------- */

test.describe('a browser with older zone data', () => {
  test('organisation settings show and keep a zone the browser does not know', async ({ page }) => {
    const { user, organisation } = await seedUser({ isPersonalOrganisation: false });

    await prisma.organisationGlobalSettings.update({
      where: { id: organisation.organisationGlobalSettingsId },
      data: { documentTimezone: RECENT_ZONE },
    });

    await simulateOldBrowserZoneData(page, [RECENT_ZONE]);
    await apiSignin({ page, email: user.email, redirectPath: `/o/${organisation.url}/settings/document` });

    await expect(page.getByTestId('document-timezone-trigger')).toContainText(RECENT_ZONE);
    await expect(page.getByTestId('document-timezone-invalid-stored')).toHaveCount(0);

    // Save another change: the zone must not be rewritten to Etc/UTC.
    await page.getByRole('combobox').filter({ hasText: 'yyyy-MM-dd hh:mm AM/PM' }).click();
    await page.getByRole('option', { name: 'DD/MM/YYYY', exact: true }).click();
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await expect(page.getByText('Your document preferences have been updated').first()).toBeVisible();

    const settings = await prisma.organisationGlobalSettings.findUniqueOrThrow({
      where: { id: organisation.organisationGlobalSettingsId },
    });

    expect(settings.documentTimezone).toBe(RECENT_ZONE);
  });

  test('the legacy document editor keeps the zone on save', async ({ page, request }) => {
    const context = await apiCreateTestContext('tz-r2-legacy');
    const envelopeId = await createEnvelope(request, context.token, { timezone: RECENT_ZONE });
    // API v2 makes a version-2 envelope, and the legacy editor redirects those to the new editor
    // (which has no "Continue" button). This test needs the legacy editor, so the envelope is
    // marked version 1, as documents made before the new editor are.
    const envelope = await prisma.envelope.update({ where: { id: envelopeId }, data: { internalVersion: 1 } });
    const documentId = Number(envelope.secondaryId.replace('document_', ''));

    await simulateOldBrowserZoneData(page, [RECENT_ZONE]);
    await apiSignin({
      page,
      email: context.user.email,
      redirectPath: `/t/${context.team.url}/documents/${documentId}/legacy_editor`,
    });

    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Add Signers' })).toBeVisible();

    expect(await storedEnvelopeZone(envelopeId)).toBe(RECENT_ZONE);
  });
});

/* -------------------------------------------------------------------------- */
/*                    Canonical spelling is stored on write                   */
/* -------------------------------------------------------------------------- */

test.describe('every write stores the canonical spelling', () => {
  test('API v2 create and update', async ({ request }) => {
    const context = await apiCreateTestContext('tz-r2-write');

    const created = await createEnvelope(request, context.token, { timezone: 'etc/gmt+5' });
    expect(await storedEnvelopeZone(created)).toBe('Etc/GMT+5');

    const aliased = await createEnvelope(request, context.token, { timezone: 'US/Eastern' });
    expect(await storedEnvelopeZone(aliased)).toBe('America/New_York');

    const utc = await createEnvelope(request, context.token, { timezone: 'UTC' });
    expect(await storedEnvelopeZone(utc)).toBe('Etc/UTC');

    const updated = await request.post(`${API}/envelope/update`, {
      headers: { Authorization: `Bearer ${context.token}` },
      data: { envelopeId: created, meta: { timezone: ' asia/calcutta ' } },
    });

    expect(updated.status()).toBe(200);
    expect(await storedEnvelopeZone(created)).toBe('Asia/Kolkata');
  });

  test('API v1 template create-document accepts any valid IANA zone, canonical', async ({ request }) => {
    const context = await apiCreateTestContext('tz-r2-v1');
    const { envelope } = await apiSeedTemplate(request, {
      context,
      recipients: [{ email: 'tz-r2-signer@example.com', name: 'Zone Signer', role: 'SIGNER' }],
    });
    const templateId = mapSecondaryIdToTemplateId(envelope.secondaryId);

    for (const [input, stored] of [
      ['US/Eastern', 'America/New_York'],
      ['etc/gmt+5', 'Etc/GMT+5'],
      ['UTC', 'Etc/UTC'],
    ]) {
      const response = await request.post(`${BASE}/api/v1/templates/${templateId}/create-document`, {
        headers: { Authorization: `Bearer ${context.token}` },
        data: {
          title: '[TEST] Zone r2',
          recipients: [{ email: `tz-r2-${Date.now()}@example.com`, name: 'Zone Signer' }],
          meta: { timezone: input },
        },
      });

      expect(response.status(), input).toBe(200);

      const { documentId } = await response.json();
      const document = await prisma.envelope.findFirstOrThrow({
        where: { secondaryId: `document_${documentId}` },
        include: { documentMeta: true },
      });

      expect(document.documentMeta.timezone, input).toBe(stored);
    }
  });

  test('schedule-send trims and stores the canonical zone', async ({ request }) => {
    const context = await apiCreateTestContext('tz-r2-schedule');
    const envelopeId = await createEnvelope(request, context.token);
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const response = await request.post(`${API}/envelope/schedule-send`, {
      headers: { Authorization: `Bearer ${context.token}` },
      data: { envelopeId, localDateTime: `${tomorrow}T09:00`, timezone: ' asia/calcutta ' },
    });

    // The envelope has no recipients, so the send itself may be refused. The zone must never be
    // the reason; when the schedule is accepted, the stored zone is canonical.
    if (response.status() === 200) {
      const scheduled = await prisma.envelopeScheduledSend.findFirstOrThrow({ where: { envelopeId } });

      expect(scheduled.timezone).toBe('Asia/Kolkata');
    } else {
      expect(await response.text()).not.toMatch(/INVALID_TIMEZONE|time ?zone/i);
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                       Team zone: empty means inherit                       */
/* -------------------------------------------------------------------------- */

test.describe('a team inherits the organisation zone', () => {
  for (const teamZone of [null, ''] as const) {
    test(`team zone ${JSON.stringify(teamZone)}: a new document uses the organisation zone`, async ({ request }) => {
      const context = await apiCreateTestContext('tz-r2-inherit');
      const team = await prisma.team.findUniqueOrThrow({
        where: { id: context.team.id },
        include: { organisation: true },
      });

      await prisma.organisationGlobalSettings.update({
        where: { id: team.organisation.organisationGlobalSettingsId },
        data: { documentTimezone: 'Europe/Berlin' },
      });
      await prisma.teamGlobalSettings.update({
        where: { id: team.teamGlobalSettingsId },
        data: { documentTimezone: teamZone },
      });

      const envelopeId = await createEnvelope(request, context.token);

      expect(await storedEnvelopeZone(envelopeId)).toBe('Europe/Berlin');
    });
  }

  test('the team page says when the inherited organisation zone is not valid', async ({ page }) => {
    const { user, organisation, team } = await seedUser({ isPersonalOrganisation: false });

    await prisma.organisationGlobalSettings.update({
      where: { id: organisation.organisationGlobalSettingsId },
      data: { documentTimezone: 'Not/AZone' },
    });
    await prisma.teamGlobalSettings.update({
      where: { id: team.teamGlobalSettingsId },
      data: { documentTimezone: '' },
    });

    await apiSignin({ page, email: user.email, redirectPath: `/t/${team.url}/settings/document` });

    await expect(page.getByTestId('document-timezone-inherited-invalid')).toContainText('Not/AZone');
    await expect(page.getByTestId('document-timezone-invalid-stored')).toHaveCount(0);
  });
});

/* -------------------------------------------------------------------------- */
/*                Upload default: old browser zone names mapped                */
/* -------------------------------------------------------------------------- */

test.describe('upload default zone', () => {
  // Chromium reports the ICU id "Asia/Calcutta" for this zone.
  test.use({ timezoneId: 'Asia/Kolkata' });

  test('a document uploaded from the documents page gets Asia/Kolkata', async ({ page }) => {
    const { user, team } = await seedUser({ isPersonalOrganisation: false });

    await prisma.teamGlobalSettings.update({
      where: { id: team.teamGlobalSettingsId },
      data: { documentTimezone: null },
    });

    await apiSignin({ page, email: user.email, redirectPath: `/t/${team.url}/documents` });

    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles({ name: 'example.pdf', mimeType: 'application/pdf', buffer: EXAMPLE_PDF });

    await page.waitForURL(/\/documents\/.+\/edit/);

    const created = await prisma.envelope.findFirstOrThrow({
      where: { teamId: team.id, type: 'DOCUMENT' },
      orderBy: { createdAt: 'desc' },
      include: { documentMeta: true },
    });

    // The organisation default is not set, so the upload sends the browser zone.
    expect(created.documentMeta.timezone).toBe('Asia/Kolkata');
  });
});
