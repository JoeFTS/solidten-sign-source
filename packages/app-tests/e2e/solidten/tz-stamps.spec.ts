/**
 * Solid Ten Sign: time zones on signed documents.
 *
 * - The signer's browser time zone is recorded on the completed audit entry (validated, optional).
 * - Junk or a missing zone never blocks a completion (API and older pages send nothing).
 * - A date format that ends in the zone stamps "... PM PST" and the signing pages never show
 *   "Invalid date" for it.
 *
 * - A document time zone that is not a real IANA zone is refused by the API (400), and a stored
 *   invalid zone (older rows) stamps date fields in UTC instead of "Invalid DateTime".
 * - The signer's zone is stored in a clean spelling ("america/new_york" -> "America/New_York").
 *
 * NOT RUN by the builder (no Playwright environment). A tester should run it against a local app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { prisma } from '@documenso/prisma';
import { seedPendingDocumentWithFullFields } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { FieldType } from '@prisma/client';

import { apiCreateTestContext, apiSeedPendingDocument } from '../fixtures/api-seeds';
import { WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';
import { signSignaturePad } from '../fixtures/signature';

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();
const API_BASE_URL = `${WEBAPP_BASE_URL}/api/v2-beta`;
const EXAMPLE_PDF = fs.readFileSync(path.join(__dirname, '../../../../assets/example.pdf'));

const apiCreateEnvelopeRaw = async (request: APIRequestContext, token: string, meta: Record<string, unknown>) => {
  const formData = new FormData();
  formData.append('payload', JSON.stringify({ title: '[TEST] Time zone validation', type: 'DOCUMENT', meta }));
  formData.append('files', new File([EXAMPLE_PDF], 'example.pdf', { type: 'application/pdf' }));

  return await request.post(`${API_BASE_URL}/envelope/create`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: formData,
  });
};

const trpcPost = async (request: APIRequestContext, path: string, json: unknown) =>
  await request.post(`${WEBAPP_BASE_URL}/api/trpc/${path}`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
    data: JSON.stringify({ json }),
  });

const seedV2Document = async (
  request: APIRequestContext,
  meta?: { dateFormat?: string; timezone?: string },
  withDateField = false,
) => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const seeded = await apiSeedPendingDocument(request, {
    title: '[TEST] Time zone stamps',
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    meta: meta as never,
    recipients: [{ email: `tz-${stamp}@test.documenso.com`, name: 'Time Zone Signer', role: 'SIGNER' as const }],
    ...(withDateField
      ? {
          fieldsPerRecipient: [
            [
              { type: 'SIGNATURE', page: 1, positionX: 10, positionY: 10, width: 15, height: 5 },
              { type: 'DATE', page: 1, positionX: 10, positionY: 30, width: 15, height: 3 },
            ],
          ],
        }
      : {}),
  });

  const recipient = await prisma.recipient.findFirstOrThrow({
    where: { envelopeId: seeded.envelope.id },
    select: { id: true, token: true },
  });

  const documentId = Number(seeded.envelope.secondaryId.split('_').pop());

  return { envelopeId: seeded.envelope.id, recipient, documentId };
};

const signSignatureField = async (request: APIRequestContext, token: string) => {
  const recipient = await prisma.recipient.findFirstOrThrow({ where: { token } });
  const field = await prisma.field.findFirstOrThrow({ where: { recipientId: recipient.id, type: 'SIGNATURE' } });

  const response = await trpcPost(request, 'envelope.field.sign', {
    token,
    fieldId: field.id,
    fieldValue: { type: 'SIGNATURE', value: recipient.name },
  });

  expect(response.ok(), await response.text()).toBeTruthy();
};

const completedEntryData = async (envelopeId: string, recipientId: number) => {
  const entry = await prisma.documentAuditLog.findFirstOrThrow({
    where: { envelopeId, type: 'DOCUMENT_RECIPIENT_COMPLETED', data: { path: ['recipientId'], equals: recipientId } },
  });

  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return entry.data as Record<string, unknown>;
};

test.describe.configure({ mode: 'parallel' });

test.describe('signer time zone on completion (API)', () => {
  test('a real zone is stored on the completed entry', async ({ request }) => {
    const { envelopeId, recipient, documentId } = await seedV2Document(request);

    await signSignatureField(request, recipient.token);

    const response = await trpcPost(request, 'recipient.completeDocumentWithToken', {
      token: recipient.token,
      documentId,
      signerTimeZone: 'America/Chicago',
    });
    expect(response.ok(), await response.text()).toBeTruthy();

    expect((await completedEntryData(envelopeId, recipient.id)).signerTimeZone).toBe('America/Chicago');
  });

  for (const junk of [
    'Mars/Olympus_Mons',
    'America/Los_Angeles\nSigned by: someone else',
    '<b>UTC</b>',
    'x'.repeat(5000),
    42,
  ]) {
    test(`junk is dropped and the completion still succeeds: ${JSON.stringify(junk).slice(0, 30)}`, async ({
      request,
    }) => {
      const { envelopeId, recipient, documentId } = await seedV2Document(request);

      await signSignatureField(request, recipient.token);

      const response = await trpcPost(request, 'recipient.completeDocumentWithToken', {
        token: recipient.token,
        documentId,
        signerTimeZone: junk,
      });
      expect(response.ok(), await response.text()).toBeTruthy();

      const data = await completedEntryData(envelopeId, recipient.id);
      expect(data).not.toHaveProperty('signerTimeZone');
    });
  }

  test('a completion without a zone (API, older page) still succeeds and stores nothing', async ({ request }) => {
    const { envelopeId, recipient, documentId } = await seedV2Document(request);

    await signSignatureField(request, recipient.token);

    const response = await trpcPost(request, 'recipient.completeDocumentWithToken', {
      token: recipient.token,
      documentId,
    });
    expect(response.ok(), await response.text()).toBeTruthy();

    expect(await completedEntryData(envelopeId, recipient.id)).not.toHaveProperty('signerTimeZone');
  });
});

test.describe('signer time zone from the browser (v1 signing page)', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('the signing page sends the browser zone', async ({ page }) => {
    const { user, team } = await seedUser();

    const { document, recipients } = await seedPendingDocumentWithFullFields({
      owner: user,
      teamId: team.id,
      recipients: ['tz-browser-signer@documenso.com'],
      fields: [FieldType.SIGNATURE],
    });

    const recipient = recipients[0];
    const signUrl = `/sign/${recipient.token}`;

    await page.goto(signUrl);
    await expect(page.getByRole('heading', { name: 'Sign Document' })).toBeVisible();

    await signSignaturePad(page);

    for (const field of recipient.fields) {
      await page.locator(`#field-${field.id}`).getByRole('button').click();
      await expect(page.locator(`#field-${field.id}`)).toHaveAttribute('data-inserted', 'true');
    }

    await page.getByRole('button', { name: 'Complete' }).click();
    await page.getByRole('button', { name: 'Sign' }).click();
    await page.waitForURL(`${signUrl}/complete`);

    expect((await completedEntryData(document.id, recipient.id)).signerTimeZone).toBe('America/New_York');
  });
});

test.describe('date format with the zone', () => {
  test('a date field stamped at completion names the document zone', async ({ request }) => {
    const { envelopeId, recipient, documentId } = await seedV2Document(
      request,
      { dateFormat: 'yyyy-MM-dd hh:mm a ZZZZ', timezone: 'America/Los_Angeles' },
      true,
    );

    await signSignatureField(request, recipient.token);

    const response = await trpcPost(request, 'recipient.completeDocumentWithToken', {
      token: recipient.token,
      documentId,
    });
    expect(response.ok(), await response.text()).toBeTruthy();

    const dateField = await prisma.field.findFirstOrThrow({ where: { envelopeId, type: 'DATE' } });

    expect(dateField.inserted).toBe(true);
    expect(dateField.customText).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} [AP]M P[SD]T$/);
  });
});

test.describe('document time zone validation (public API v2)', () => {
  test('an invalid zone is refused with a 400 on create', async ({ request }) => {
    const { token } = await apiCreateTestContext('e2e-tz-invalid');

    const response = await apiCreateEnvelopeRaw(request, token, { timezone: 'Not/AZone' });

    expect(response.status()).toBe(400);
    expect(await response.text()).toContain('valid IANA time zone');
  });

  test('a valid zone is accepted and stored trimmed', async ({ request }) => {
    const { token } = await apiCreateTestContext('e2e-tz-valid');

    const response = await apiCreateEnvelopeRaw(request, token, { timezone: '  America/Denver ' });
    expect(response.ok(), await response.text()).toBeTruthy();

    const { id } = (await response.json()) as { id: string };
    const envelope = await prisma.envelope.findUniqueOrThrow({ where: { id }, include: { documentMeta: true } });

    expect(envelope.documentMeta.timezone).toBe('America/Denver');
  });

  test('an invalid zone is refused with a 400 on update', async ({ request }) => {
    const { token } = await apiCreateTestContext('e2e-tz-update');

    const created = await apiCreateEnvelopeRaw(request, token, {});
    expect(created.ok(), await created.text()).toBeTruthy();
    const { id } = (await created.json()) as { id: string };

    const response = await request.post(`${API_BASE_URL}/envelope/update`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: { envelopeId: id, meta: { timezone: 'Mars/Olympus_Mons' } },
    });

    expect(response.status()).toBe(400);

    const envelope = await prisma.envelope.findUniqueOrThrow({ where: { id }, include: { documentMeta: true } });
    expect(envelope.documentMeta.timezone).not.toBe('Mars/Olympus_Mons');
  });
});

test.describe('a stored invalid zone (older rows) still signs', () => {
  test('the date field is stamped in UTC, never "Invalid DateTime"', async ({ request }) => {
    const { envelopeId, recipient, documentId } = await seedV2Document(
      request,
      { dateFormat: 'yyyy-MM-dd hh:mm a ZZZZ', timezone: 'America/Los_Angeles' },
      true,
    );

    // Simulate a row written before the zone was validated.
    const envelope = await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } });
    await prisma.documentMeta.update({ where: { id: envelope.documentMetaId }, data: { timezone: 'Not/AZone' } });

    await signSignatureField(request, recipient.token);

    const response = await trpcPost(request, 'recipient.completeDocumentWithToken', {
      token: recipient.token,
      documentId,
    });
    expect(response.ok(), await response.text()).toBeTruthy();

    const dateField = await prisma.field.findFirstOrThrow({ where: { envelopeId, type: 'DATE' } });

    expect(dateField.inserted).toBe(true);
    expect(dateField.customText).not.toContain('Invalid');
    expect(dateField.customText).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} [AP]M UTC$/);
  });
});

test.describe('signer time zone spelling', () => {
  for (const [sent, stored] of [
    ['america/new_york', 'America/New_York'],
    ['US/Eastern', 'America/New_York'],
    ['Asia/Kolkata', 'Asia/Kolkata'],
    ['Etc/GMT+5', 'Etc/GMT+5'],
  ] as const) {
    test(`${sent} is stored as ${stored}`, async ({ request }) => {
      const { envelopeId, recipient, documentId } = await seedV2Document(request);

      await signSignatureField(request, recipient.token);

      const response = await trpcPost(request, 'recipient.completeDocumentWithToken', {
        token: recipient.token,
        documentId,
        signerTimeZone: sent,
      });
      expect(response.ok(), await response.text()).toBeTruthy();

      expect((await completedEntryData(envelopeId, recipient.id)).signerTimeZone).toBe(stored);
    });
  }
});
