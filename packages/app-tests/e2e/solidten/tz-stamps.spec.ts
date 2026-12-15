/**
 * Solid Ten Sign: time zones on signed documents.
 *
 * - The signer's browser time zone is recorded on the completed audit entry (validated, optional).
 * - Junk or a missing zone never blocks a completion (API and older pages send nothing).
 * - A date format that ends in the zone stamps "... PM PST" and the signing pages never show
 *   "Invalid date" for it.
 *
 * NOT RUN by the builder (no Playwright environment). A tester should run it against a local app.
 */
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { prisma } from '@documenso/prisma';
import { seedPendingDocumentWithFullFields } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { FieldType } from '@prisma/client';

import { apiSeedPendingDocument } from '../fixtures/api-seeds';
import { WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';
import { signSignaturePad } from '../fixtures/signature';

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();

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
