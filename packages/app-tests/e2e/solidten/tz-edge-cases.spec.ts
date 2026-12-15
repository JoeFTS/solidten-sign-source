/**
 * Solid Ten Sign: time zone edge cases found after the zone validation (final45).
 *
 * - M1: embedded v2 authoring saves a document whose stored zone is not valid, and creates one
 *   while the organisation default zone is not valid. The zone is stored as Etc/UTC.
 * - M2: organisation and team Document preferences save while the stored default zone is not
 *   valid. The field shows Etc/UTC and a note about the stored value.
 * - M3: API v1 template routes (create-document, generate-document) refuse a zone that is not an
 *   IANA name with a 400, trim a valid one, and still accept an omitted one.
 * - L2: schedule-send refuses an offset ("+03:00") as the schedule zone.
 *
 * NOT RUN by the builder (no Playwright environment). A tester should run it against a local app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { mapSecondaryIdToTemplateId } from '@documenso/lib/utils/envelope';
import { prisma } from '@documenso/prisma';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from '@playwright/test';

import { apiCreateTestContext, apiSeedTemplate } from '../fixtures/api-seeds';
import { apiSignin } from '../fixtures/authentication';
import {
  addEnvelopeItemPdf,
  openEmbeddedEnvelopeEditor,
  persistEmbeddedEnvelope,
  setRecipientEmail,
} from '../fixtures/envelope-editor';

const BASE = NEXT_PUBLIC_WEBAPP_URL();
const EXAMPLE_PDF = fs.readFileSync(path.join(__dirname, '../../../../assets/example.pdf'));

const INVALID_ZONES = ['Not/AZone', 'UTC+3', '+03:00', 'local', '<script>', 'x'.repeat(65)];

const setOrganisationZone = async (teamId: number, documentTimezone: string | null) => {
  const team = await prisma.team.findUniqueOrThrow({
    where: { id: teamId },
    include: { organisation: true },
  });

  await prisma.organisationGlobalSettings.update({
    where: { id: team.organisation.organisationGlobalSettingsId },
    data: { documentTimezone },
  });

  return team;
};

/* -------------------------------------------------------------------------- */
/*                         M1: embedded v2 authoring                          */
/* -------------------------------------------------------------------------- */

test.describe('M1: embedded v2 authoring with a stored invalid zone', () => {
  for (const envelopeType of ['DOCUMENT', 'TEMPLATE'] as const) {
    test(`edit: a ${envelopeType.toLowerCase()} with zone Not/AZone saves; zone becomes Etc/UTC`, async ({ page }) => {
      const surface = await openEmbeddedEnvelopeEditor(page, {
        envelopeType,
        mode: 'edit',
      });

      const envelope = await prisma.envelope.findUniqueOrThrow({
        where: { id: surface.envelopeId },
      });

      await prisma.documentMeta.update({
        where: { id: envelope.documentMetaId },
        data: { timezone: 'Not/AZone' },
      });

      // The loader reads the zone, so load the page again.
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();

      // Do not open the settings dialog: it repairs the zone on its own (that was the workaround).
      await persistEmbeddedEnvelope(surface);

      const meta = await prisma.documentMeta.findUniqueOrThrow({
        where: { id: envelope.documentMetaId },
      });

      expect(meta.timezone).toBe('Etc/UTC');
    });
  }

  test('edit: a valid zone is kept as it is', async ({ page }) => {
    const surface = await openEmbeddedEnvelopeEditor(page, {
      envelopeType: 'DOCUMENT',
      mode: 'edit',
    });

    const envelope = await prisma.envelope.findUniqueOrThrow({
      where: { id: surface.envelopeId },
    });

    await prisma.documentMeta.update({
      where: { id: envelope.documentMetaId },
      data: { timezone: 'America/Los_Angeles' },
    });

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();

    await persistEmbeddedEnvelope(surface);

    const meta = await prisma.documentMeta.findUniqueOrThrow({
      where: { id: envelope.documentMetaId },
    });

    expect(meta.timezone).toBe('America/Los_Angeles');
  });

  test('create: an invalid organisation default zone does not block creation', async ({ page }) => {
    const surface = await openEmbeddedEnvelopeEditor(page, {
      envelopeType: 'DOCUMENT',
      mode: 'create',
    });

    await setOrganisationZone(surface.teamId, 'Not/AZone');

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();

    await addEnvelopeItemPdf(surface.root);
    await setRecipientEmail(surface.root, 0, `tz-edge-${Date.now()}@test.documenso.com`);

    // Do not open the settings dialog (see above).
    await persistEmbeddedEnvelope(surface);

    const created = await prisma.envelope.findFirstOrThrow({
      where: { teamId: surface.teamId, type: 'DOCUMENT' },
      orderBy: { createdAt: 'desc' },
      include: { documentMeta: true },
    });

    expect(created.documentMeta.timezone).toBe('Etc/UTC');
  });
});

/* -------------------------------------------------------------------------- */
/*                        M2: document preferences forms                      */
/* -------------------------------------------------------------------------- */

test.describe('M2: document preferences with a stored invalid default zone', () => {
  test('organisation: shows Etc/UTC and a note, saves another change, stores Etc/UTC', async ({ page }) => {
    const { user, organisation } = await seedUser({
      isPersonalOrganisation: false,
    });

    await prisma.organisationGlobalSettings.update({
      where: { id: organisation.organisationGlobalSettingsId },
      data: { documentTimezone: 'Not/AZone' },
    });

    await apiSignin({
      page,
      email: user.email,
      redirectPath: `/o/${organisation.url}/settings/document`,
    });

    await expect(page.getByTestId('document-timezone-trigger')).toContainText('Etc/UTC');
    await expect(page.getByTestId('document-timezone-invalid-stored')).toContainText('Not/AZone');

    // Change something else and save.
    await page.getByRole('combobox').filter({ hasText: 'yyyy-MM-dd hh:mm AM/PM' }).click();
    await page.getByRole('option', { name: 'DD/MM/YYYY', exact: true }).click();
    await page.getByRole('button', { name: 'Save changes' }).first().click();

    await expect(page.getByText('Your document preferences have been updated').first()).toBeVisible();
    await expect(page.getByTestId('document-timezone-invalid-stored')).toHaveCount(0);

    const settings = await prisma.organisationGlobalSettings.findUniqueOrThrow({
      where: { id: organisation.organisationGlobalSettingsId },
    });

    expect(settings.documentTimezone).toBe('Etc/UTC');
    expect(settings.documentDateFormat).toBe('dd/MM/yyyy');
  });

  test('team: shows Etc/UTC (not "inherit"), saves another change, stores Etc/UTC', async ({ page }) => {
    const { user, team } = await seedUser({ isPersonalOrganisation: false });

    await prisma.teamGlobalSettings.update({
      where: { id: team.teamGlobalSettingsId },
      data: { documentTimezone: 'UTC+3' },
    });

    await apiSignin({
      page,
      email: user.email,
      redirectPath: `/t/${team.url}/settings/document`,
    });

    await expect(page.getByTestId('document-timezone-trigger')).toContainText('Etc/UTC');
    await expect(page.getByTestId('document-timezone-invalid-stored')).toContainText('UTC+3');

    await page.getByTestId('document-visibility-trigger').click();
    await page.getByRole('option', { name: 'Only managers and above can' }).click();
    await page.getByRole('button', { name: 'Save changes' }).first().click();

    await expect(page.getByText('Your document preferences have been updated').first()).toBeVisible();

    const settings = await prisma.teamGlobalSettings.findUniqueOrThrow({
      where: { id: team.teamGlobalSettingsId },
    });

    expect(settings.documentTimezone).toBe('Etc/UTC');
  });

  test('a valid stored zone shows no note', async ({ page }) => {
    const { user, organisation } = await seedUser({
      isPersonalOrganisation: false,
    });

    await prisma.organisationGlobalSettings.update({
      where: { id: organisation.organisationGlobalSettingsId },
      data: { documentTimezone: 'Europe/Berlin' },
    });

    await apiSignin({
      page,
      email: user.email,
      redirectPath: `/o/${organisation.url}/settings/document`,
    });

    await expect(page.getByTestId('document-timezone-trigger')).toContainText('Europe/Berlin');
    await expect(page.getByTestId('document-timezone-invalid-stored')).toHaveCount(0);
  });
});

/* -------------------------------------------------------------------------- */
/*                        M3: API v1 template routes                          */
/* -------------------------------------------------------------------------- */

test.describe('M3: API v1 template routes check meta.timezone', () => {
  const seedV1Template = async (request: APIRequestContext) => {
    const context = await apiCreateTestContext('tz-edge-v1');
    const { envelope } = await apiSeedTemplate(request, {
      context,
      recipients: [
        {
          email: 'tz-edge-signer@example.com',
          name: 'Zone Signer',
          role: 'SIGNER',
        },
      ],
    });
    const recipient = await prisma.recipient.findFirstOrThrow({
      where: { envelopeId: envelope.id },
    });

    return {
      context,
      recipient,
      templateId: mapSecondaryIdToTemplateId(envelope.secondaryId),
    };
  };

  const createDocument = async (
    request: APIRequestContext,
    token: string,
    templateId: number,
    meta: Record<string, unknown> | undefined,
  ) =>
    await request.post(`${BASE}/api/v1/templates/${templateId}/create-document`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        title: '[TEST] Zone from template',
        recipients: [{ email: `tz-edge-${Date.now()}@example.com`, name: 'Zone Signer' }],
        ...(meta ? { meta } : {}),
      },
    });

  const generateDocument = async (
    request: APIRequestContext,
    token: string,
    templateId: number,
    recipientId: number,
    meta: Record<string, unknown> | undefined,
  ) =>
    await request.post(`${BASE}/api/v1/templates/${templateId}/generate-document`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        recipients: [
          {
            id: recipientId,
            email: `tz-edge-${Date.now()}@example.com`,
            name: 'Zone Signer',
          },
        ],
        ...(meta ? { meta } : {}),
      },
    });

  const storedZone = async (documentId: number) => {
    const envelope = await prisma.envelope.findFirstOrThrow({
      where: { secondaryId: `document_${documentId}` },
      include: { documentMeta: true },
    });

    return envelope.documentMeta.timezone;
  };

  test('create-document refuses invalid zones with 400 and creates nothing', async ({ request }) => {
    const { context, templateId } = await seedV1Template(request);
    const before = await prisma.envelope.count({
      where: { teamId: context.team.id, type: 'DOCUMENT' },
    });

    for (const timezone of INVALID_ZONES) {
      const response = await createDocument(request, context.token, templateId, { timezone });

      expect(response.status(), timezone).toBe(400);
      expect((await response.json()).message, timezone).toContain('Invalid timezone');
    }

    expect(
      await prisma.envelope.count({
        where: { teamId: context.team.id, type: 'DOCUMENT' },
      }),
    ).toBe(before);
  });

  test('generate-document refuses invalid zones with 400 and creates nothing', async ({ request }) => {
    const { context, templateId, recipient } = await seedV1Template(request);
    const before = await prisma.envelope.count({
      where: { teamId: context.team.id, type: 'DOCUMENT' },
    });

    for (const timezone of INVALID_ZONES) {
      const response = await generateDocument(request, context.token, templateId, recipient.id, { timezone });

      expect(response.status(), timezone).toBe(400);
      expect((await response.json()).message, timezone).toContain('Invalid timezone');
    }

    expect(
      await prisma.envelope.count({
        where: { teamId: context.team.id, type: 'DOCUMENT' },
      }),
    ).toBe(before);
  });

  test('a valid zone is trimmed and stored; an omitted zone still works', async ({ request }) => {
    const { context, templateId, recipient } = await seedV1Template(request);

    const created = await createDocument(request, context.token, templateId, {
      timezone: '  America/Denver ',
    });
    expect(created.status()).toBe(200);
    expect(await storedZone((await created.json()).documentId)).toBe('America/Denver');

    const generated = await generateDocument(request, context.token, templateId, recipient.id, {
      timezone: 'Europe/Berlin',
    });
    expect(generated.status()).toBe(200);
    expect(await storedZone((await generated.json()).documentId)).toBe('Europe/Berlin');

    const omitted = await generateDocument(request, context.token, templateId, recipient.id, undefined);
    expect(omitted.status()).toBe(200);

    const omittedCreate = await createDocument(request, context.token, templateId, { subject: 'No zone' });
    expect(omittedCreate.status()).toBe(200);
  });
});

/* -------------------------------------------------------------------------- */
/*                              L2: schedule-send                             */
/* -------------------------------------------------------------------------- */

const tomorrowAtNine = () => `${new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)}T09:00`;

test.describe('L2: schedule-send zone', () => {
  test('an offset is refused as the schedule zone', async ({ request }) => {
    const context = await apiCreateTestContext('tz-edge-schedule');

    const formData = new FormData();
    formData.append('payload', JSON.stringify({ title: '[TEST] Schedule zone', type: 'DOCUMENT' }));
    formData.append('files', new File([EXAMPLE_PDF], 'example.pdf', { type: 'application/pdf' }));

    const created = await request.post(`${BASE}/api/v2-beta/envelope/create`, {
      headers: { Authorization: `Bearer ${context.token}` },
      multipart: formData,
    });

    expect(created.status()).toBe(200);

    const { id: envelopeId } = await created.json();

    const response = await request.post(`${BASE}/api/v2-beta/envelope/schedule-send`, {
      headers: { Authorization: `Bearer ${context.token}` },
      data: {
        envelopeId,
        localDateTime: tomorrowAtNine(),
        timezone: '+03:00',
      },
    });

    expect(response.status()).toBe(400);
    expect(await prisma.envelopeScheduledSend.count({ where: { envelopeId } })).toBe(0);
  });
});
