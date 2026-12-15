/**
 * Solid Ten Sign: time zone model, round 3. Validity and old-name mapping come from ONE bundled
 * zone table (packages/lib/constants/time-zone-data.ts, from tzdata), the same on the server and in
 * every browser. No validity decision asks the runtime's ICU.
 *
 * - M-1: names that are not tzdata names (Java-era "BST", "IST", "SST", "PST"; "SystemV/EST5") are
 *   refused on every write path, although Node's ICU accepts them. Real tzdata names are accepted.
 * - L-1: a browser that knows "Europe/Kyiv" only as "Europe/Kiev" gets a "Send later" default time.
 * - L-2: an upload from a browser that reports an older name ("America/Thunder_Bay") stores the
 *   current name, not Etc/UTC.
 * - INFO 1: duplicating a document stores the canonical zone of the copy.
 * - INFO 5: the API v1 OpenAPI zone field is a string with a description, not an enum.
 *
 * L-3 (version-1 date field display in an old browser) is covered by the unit tests
 * (packages/lib/utils/time-zone.test.ts), which run the same display code with Intl refusing the zone.
 *
 * NOT RUN by the builder (no Playwright environment). A tester should run it against a local app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { prisma } from '@documenso/prisma';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

import { apiCreateTestContext } from '../fixtures/api-seeds';
import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

const BASE = NEXT_PUBLIC_WEBAPP_URL();
const API = `${BASE}/api/v2-beta`;
const EXAMPLE_PDF = fs.readFileSync(path.join(__dirname, '../../../../assets/example.pdf'));

/**
 * Makes this page's Intl behave like an old browser: it refuses `unknownZones`, and (when given)
 * reports `reported` as its own zone.
 */
const simulateOldBrowser = async (page: Page, unknownZones: string[], reported?: string) => {
  await page.addInitScript(
    ({ zones, own }: { zones: string[]; own: string | null }) => {
      const unknown = new Set(zones.map((zone) => zone.toLowerCase()));
      const Real = Intl.DateTimeFormat;

      const Fake = ((locales?: string | string[], options?: Intl.DateTimeFormatOptions) => {
        if (options?.timeZone && unknown.has(String(options.timeZone).toLowerCase())) {
          throw new RangeError(`Invalid time zone specified: ${options.timeZone}`);
        }

        const formatter = new Real(locales, options);

        if (own === null || options?.timeZone) {
          return formatter;
        }

        return new Proxy(formatter, {
          get(target, property) {
            if (property === 'resolvedOptions') {
              return () => ({ ...target.resolvedOptions(), timeZone: own });
            }

            const value = Reflect.get(target, property, target);

            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      }) as unknown as typeof Intl.DateTimeFormat;

      Fake.supportedLocalesOf = Real.supportedLocalesOf;
      Intl.DateTimeFormat = Fake;
    },
    { zones: unknownZones, own: reported ?? null },
  );
};

const createEnvelopeResponse = async (
  request: APIRequestContext,
  token: string,
  meta?: Record<string, unknown>,
  recipients?: unknown[],
) => {
  const formData = new FormData();
  formData.append(
    'payload',
    JSON.stringify({
      title: '[TEST] Zone r3',
      type: 'DOCUMENT',
      ...(meta ? { meta } : {}),
      ...(recipients ? { recipients } : {}),
    }),
  );
  formData.append('files', new File([EXAMPLE_PDF], 'example.pdf', { type: 'application/pdf' }));

  return await request.post(`${API}/envelope/create`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: formData,
  });
};

const createEnvelope = async (
  request: APIRequestContext,
  token: string,
  meta?: Record<string, unknown>,
  recipients?: unknown[],
) => {
  const response = await createEnvelopeResponse(request, token, meta, recipients);

  expect(response.status(), await response.text()).toBe(200);

  return (await response.json()).id as string;
};

const storedEnvelopeZone = async (envelopeId: string) => {
  const envelope = await prisma.envelope.findUniqueOrThrow({
    where: { id: envelopeId },
    include: { documentMeta: true },
  });

  return envelope.documentMeta.timezone;
};

const SIGNER = () => ({
  email: `tz-r3-${Date.now()}-${Math.random().toString(36).slice(2)}@test.documenso.com`,
  name: 'Zone Signer',
  role: 'SIGNER',
  fields: [
    {
      type: 'SIGNATURE',
      page: 1,
      positionX: 10,
      positionY: 10,
      width: 10,
      height: 5,
      fieldMeta: { type: 'signature' },
    },
  ],
});

/* -------------------------------------------------------------------------- */
/*                 M-1: only tzdata names are valid, everywhere                */
/* -------------------------------------------------------------------------- */

test.describe('M-1: names that are not tzdata names are refused', () => {
  for (const name of ['BST', 'IST', 'SST', 'PST', 'CST', 'SystemV/EST5', 'US/Pacific-New']) {
    test(`API v2 create refuses ${name}`, async ({ request }) => {
      const context = await apiCreateTestContext('tz-r3-refuse');

      const response = await createEnvelopeResponse(request, context.token, { timezone: name });

      expect(response.status(), name).toBe(400);
      expect(await response.text()).toContain('valid IANA time zone name');
    });
  }

  test('schedule-send refuses BST (it went out 6 hours early as Asia/Dhaka)', async ({ request }) => {
    const context = await apiCreateTestContext('tz-r3-schedule-bst');
    const envelopeId = await createEnvelope(request, context.token, undefined, [SIGNER()]);
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const response = await request.post(`${API}/envelope/schedule-send`, {
      headers: { Authorization: `Bearer ${context.token}` },
      data: { envelopeId, localDateTime: `${tomorrow}T09:00`, timezone: 'BST' },
    });

    expect(response.status()).toBeGreaterThanOrEqual(400);
    expect(await prisma.envelopeScheduledSend.count({ where: { envelopeId } })).toBe(0);
  });

  test('organisation settings (tRPC) refuse BST and keep the stored zone', async ({ page }) => {
    const { user, organisation } = await seedUser({ isPersonalOrganisation: false });

    await prisma.organisationGlobalSettings.update({
      where: { id: organisation.organisationGlobalSettingsId },
      data: { documentTimezone: 'Europe/London' },
    });

    await apiSignin({ page, email: user.email, redirectPath: `/o/${organisation.url}/settings/document` });

    const response = await page.context().request.post(`${BASE}/api/trpc/organisation.settings.update`, {
      headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
      data: { json: { organisationId: organisation.id, data: { documentTimezone: 'BST' } } },
    });

    expect(response.ok()).toBe(false);
    // Refused by the zone check (not by a missing header or a wrong route).
    expect(await response.text()).toContain('valid IANA time zone name');

    const settings = await prisma.organisationGlobalSettings.findUniqueOrThrow({
      where: { id: organisation.organisationGlobalSettingsId },
    });

    expect(settings.documentTimezone).toBe('Europe/London');
  });

  test('real tzdata names and old names are accepted and stored canonical', async ({ request }) => {
    const context = await apiCreateTestContext('tz-r3-accept');

    for (const [input, stored] of [
      ['EST', 'America/Panama'],
      ['CET', 'Europe/Brussels'],
      ['Etc/GMT+5', 'Etc/GMT+5'],
      ['etc/gmt-14', 'Etc/GMT-14'],
      ['America/Thunder_Bay', 'America/Toronto'],
      ['iceland', 'Atlantic/Reykjavik'],
      ['GMT', 'Etc/UTC'],
      ['America/Ciudad_Juarez', 'America/Ciudad_Juarez'],
    ]) {
      const envelopeId = await createEnvelope(request, context.token, { timezone: input });

      expect(await storedEnvelopeZone(envelopeId), input).toBe(stored);
    }
  });
});

/* -------------------------------------------------------------------------- */
/*            L-1: an old browser gets a "Send later" default time            */
/* -------------------------------------------------------------------------- */

test.describe('L-1: Send later in a browser that knows Kyiv only as Kiev', () => {
  test.use({ timezoneId: 'Europe/Kyiv' });

  test('the default time is tomorrow 09:00 and the label names Europe/Kyiv', async ({ page, request }) => {
    const context = await apiCreateTestContext('tz-r3-send-later');
    const envelopeId = await createEnvelope(request, context.token, undefined, [SIGNER()]);

    await simulateOldBrowser(page, ['Europe/Kyiv'], 'Europe/Kiev');
    await apiSignin({
      page,
      email: context.user.email,
      redirectPath: `/t/${context.team.url}/documents/${envelopeId}/edit`,
    });

    await page.locator('button[title="Send Envelope"]').click();
    await expect(page.getByRole('heading', { name: 'Send Document' })).toBeVisible();

    await page.getByTestId('schedule-send-fields').getByRole('switch').click();

    await expect(page.getByText('Time zone: Europe/Kyiv')).toBeVisible();
    await expect(page.locator('input[type="datetime-local"]')).toHaveValue(/^\d{4}-\d{2}-\d{2}T09:00$/);

    await page.getByRole('button', { name: 'Schedule', exact: true }).click();

    await expect.poll(async () => await prisma.envelopeScheduledSend.count({ where: { envelopeId } })).toBe(1);

    const scheduled = await prisma.envelopeScheduledSend.findFirstOrThrow({ where: { envelopeId } });

    expect(scheduled.timezone).toBe('Europe/Kyiv');
    // 09:00 in Kyiv is 07:00 UTC in winter, 06:00 UTC in summer.
    expect([6, 7]).toContain(scheduled.scheduledAt.getUTCHours());
  });
});

/* -------------------------------------------------------------------------- */
/*        L-2: an upload from a browser that reports an older zone name        */
/* -------------------------------------------------------------------------- */

test.describe('L-2: upload default from a browser with older zone names', () => {
  test.use({ timezoneId: 'America/Toronto' });

  test('a browser that reports America/Thunder_Bay uploads with America/Toronto', async ({ page }) => {
    const { user, team } = await seedUser({ isPersonalOrganisation: false });

    await prisma.teamGlobalSettings.update({
      where: { id: team.teamGlobalSettingsId },
      data: { documentTimezone: null },
    });

    await simulateOldBrowser(page, [], 'America/Thunder_Bay');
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

    expect(created.documentMeta.timezone).toBe('America/Toronto');
  });
});

/* -------------------------------------------------------------------------- */
/*                INFO 1: a duplicate stores the canonical zone                */
/* -------------------------------------------------------------------------- */

test.describe('INFO 1: duplicate', () => {
  for (const [storedRaw, expected] of [
    ['asia/calcutta', 'Asia/Kolkata'],
    ['UTC', 'Etc/UTC'],
    ['Not/AZone', 'Etc/UTC'],
    ['BST', 'Etc/UTC'],
  ] as const) {
    test(`a document stored as ${storedRaw} is copied as ${expected}`, async ({ request }) => {
      const context = await apiCreateTestContext('tz-r3-duplicate');
      const envelopeId = await createEnvelope(request, context.token);
      const envelope = await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } });

      // A row written before zones were checked.
      await prisma.documentMeta.update({ where: { id: envelope.documentMetaId }, data: { timezone: storedRaw } });

      const response = await request.post(`${API}/envelope/duplicate`, {
        headers: { Authorization: `Bearer ${context.token}` },
        data: { envelopeId },
      });

      expect(response.status(), await response.text()).toBe(200);

      const { id } = await response.json();

      expect(await storedEnvelopeZone(id)).toBe(expected);
      // The original row is not rewritten.
      expect(await storedEnvelopeZone(envelopeId)).toBe(storedRaw);
    });
  }
});

/* -------------------------------------------------------------------------- */
/*                 INFO 5: API v1 OpenAPI describes the same set               */
/* -------------------------------------------------------------------------- */

test('INFO 5: the API v1 OpenAPI zone fields are strings without an enum', async ({ request }) => {
  const response = await request.get(`${BASE}/api/v1/openapi.json`);

  expect(response.status()).toBe(200);

  const text = await response.text();

  // The list of zones is no longer an enum anywhere in the v1 document.
  expect(text).not.toContain('"Pacific/Kiritimati"');
  expect(text).toContain('Abbreviations such as PST or BST are refused');
});
