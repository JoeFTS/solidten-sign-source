/**
 * Solid Ten Sign: "opened" is recorded when the signer acts on the signing page, not when a mail
 * scanner fetches the link (NEXT_PRIVATE_ST_OPENED_BY_SIGNER).
 *
 * The app and this spec must agree on the switch: run the spec with the same value the app was
 * started with. With it on, every test but the last runs; with it off, only the last. A mismatch
 * fails the first test that runs, loudly.
 */
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { getDocumentCertificateAuditLogs } from '@documenso/lib/server-only/document/get-document-certificate-audit-logs';
import { prisma } from '@documenso/prisma';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

import { apiSeedPendingDocument } from '../fixtures/api-seeds';
import { WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();
const IS_SWITCH_ON = process.env.NEXT_PRIVATE_ST_OPENED_BY_SIGNER === 'true';

const SCANNER_USER_AGENT = 'Mozilla/5.0 (compatible; SafeLinksScanner/1.0; +https://example.com/scanner)';

test.describe.configure({ mode: 'parallel' });

type SeededRecipient = { id: number; token: string; email: string };

const seedDocument = async (request: APIRequestContext, signerCount = 1) => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const seeded = await apiSeedPendingDocument(request, {
    title: '[TEST] Opened by signer',
    recipients: Array.from({ length: signerCount }, (_, index) => ({
      email: `opened-${index}-${stamp}@test.documenso.com`,
      name: `Opened Signer ${index + 1}`,
      role: 'SIGNER' as const,
    })),
  });

  const recipients: SeededRecipient[] = await prisma.recipient.findMany({
    where: { envelopeId: seeded.envelope.id },
    orderBy: { id: 'asc' },
    select: { id: true, token: true, email: true },
  });

  const documentId = Number(seeded.envelope.secondaryId.split('_').pop());

  return { envelopeId: seeded.envelope.id, recipients, documentId };
};

const trpcPost = async (request: APIRequestContext, path: string, json: unknown, userAgent?: string) =>
  await request.post(`${WEBAPP_BASE_URL}/api/trpc/${path}`, {
    headers: {
      ...WEBAPP_ORIGIN_HEADERS,
      'content-type': 'application/json',
      ...(userAgent ? { 'user-agent': userAgent } : {}),
    },
    data: JSON.stringify({ json }),
  });

const markOpened = async (request: APIRequestContext, token: string) =>
  await trpcPost(request, 'recipient.markDocumentOpenedWithToken', { token });

const signField = async (request: APIRequestContext, token: string, userAgent?: string) => {
  const recipient = await prisma.recipient.findFirstOrThrow({ where: { token } });
  const field = await prisma.field.findFirstOrThrow({ where: { recipientId: recipient.id, type: 'SIGNATURE' } });

  return await trpcPost(
    request,
    'envelope.field.sign',
    { token, fieldId: field.id, fieldValue: { type: 'SIGNATURE', value: recipient.name } },
    userAgent,
  );
};

const logsOf = async (envelopeId: string, recipientId: number, type: 'DOCUMENT_OPENED' | 'DOCUMENT_VIEWED') =>
  await prisma.documentAuditLog.findMany({
    where: { envelopeId, type, data: { path: ['recipientId'], equals: recipientId } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

const readStatusOf = async (recipientId: number) =>
  (await prisma.recipient.findUniqueOrThrow({ where: { id: recipientId } })).readStatus;

/** A plain fetch of the link, as a mail scanner does it: no JavaScript runs. */
const scannerFetch = async (request: APIRequestContext, path: string) => {
  const response = await request.get(`${WEBAPP_BASE_URL}${path}`, {
    headers: { 'user-agent': SCANNER_USER_AGENT },
    maxRedirects: 0,
  });

  expect(response.status()).toBe(200);
};

const openInBrowser = async (browser: Browser, path: string) => {
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto(`${WEBAPP_BASE_URL}${path}`);
  await page.waitForLoadState('networkidle');

  return { context, page };
};

const moveMouse = async (page: Page) => {
  await page.mouse.move(200, 200);
  await page.mouse.move(260, 240, { steps: 4 });
};

test.describe('switch on', () => {
  test.skip(!IS_SWITCH_ON, 'needs an app started with NEXT_PRIVATE_ST_OPENED_BY_SIGNER=true');

  test('a plain fetch of the link records the request, not an open', async ({ request }) => {
    const { envelopeId, recipients } = await seedDocument(request);
    const [recipient] = recipients;

    await scannerFetch(request, `/sign/${recipient.token}`);

    expect(await readStatusOf(recipient.id)).toBe('NOT_OPENED');
    expect(await logsOf(envelopeId, recipient.id, 'DOCUMENT_OPENED')).toHaveLength(0);

    const viewed = await logsOf(envelopeId, recipient.id, 'DOCUMENT_VIEWED');
    expect(viewed).toHaveLength(1);
    expect(viewed[0].userAgent).toBe(SCANNER_USER_AGENT);
    expect(viewed[0].data).toMatchObject({ linkRequestOnly: true });
  });

  test('a page that loads and gets no input is not opened; the first input opens it once', async ({
    browser,
    request,
  }) => {
    const { envelopeId, recipients } = await seedDocument(request);
    const [recipient] = recipients;

    const { context, page } = await openInBrowser(browser, `/sign/${recipient.token}`);
    const browserUserAgent = await page.evaluate(() => navigator.userAgent);

    await page.waitForTimeout(6000);
    expect(await readStatusOf(recipient.id)).toBe('NOT_OPENED');

    await moveMouse(page);
    await expect.poll(async () => await readStatusOf(recipient.id), { timeout: 10_000 }).toBe('OPENED');

    const opened = await logsOf(envelopeId, recipient.id, 'DOCUMENT_OPENED');
    expect(opened).toHaveLength(1);
    expect(opened[0].userAgent).toBe(browserUserAgent);

    await page.mouse.wheel(0, 400);
    await page.keyboard.press('Tab');
    await page.reload();
    await page.waitForLoadState('networkidle');
    await moveMouse(page);
    await page.waitForTimeout(2000);

    expect(await logsOf(envelopeId, recipient.id, 'DOCUMENT_OPENED')).toHaveLength(1);

    await context.close();
  });

  test('a scroll with the wheel opens it too', async ({ browser, request }) => {
    const { recipients } = await seedDocument(request);
    const [recipient] = recipients;

    const { context, page } = await openInBrowser(browser, `/sign/${recipient.token}`);

    await page.mouse.wheel(0, 300);
    await expect.poll(async () => await readStatusOf(recipient.id), { timeout: 10_000 }).toBe('OPENED');

    await context.close();
  });

  test('a signing call without the open call records "opened" first, with its own metadata', async ({ request }) => {
    const { envelopeId, recipients } = await seedDocument(request);
    const [recipient] = recipients;
    const signerUserAgent = 'SignerBrowser/1.0 (blocked opened call)';

    await scannerFetch(request, `/sign/${recipient.token}`);

    const response = await signField(request, recipient.token, signerUserAgent);
    expect(response.ok(), await response.text()).toBeTruthy();

    const opened = await logsOf(envelopeId, recipient.id, 'DOCUMENT_OPENED');
    expect(opened).toHaveLength(1);
    expect(opened[0].userAgent).toBe(signerUserAgent);

    const inserted = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'DOCUMENT_FIELD_INSERTED' },
    });
    expect(opened[0].createdAt.getTime()).toBeLessThanOrEqual(inserted.createdAt.getTime());

    const certificate = await getDocumentCertificateAuditLogs({ envelopeId });
    const [firstOpened] = certificate.DOCUMENT_OPENED.filter((log) => log.data.recipientId === recipient.id);
    expect(firstOpened.userAgent).toBe(signerUserAgent);
  });

  test('out of turn, the open call refuses, but a field signing call still records "opened" first', async ({
    request,
  }) => {
    const { envelopeId, recipients } = await seedDocument(request, 2);
    const [, second] = recipients;

    await prisma.documentMeta.update({
      where: { id: (await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).documentMetaId },
      data: { signingOrder: 'SEQUENTIAL' },
    });
    await prisma.recipient.update({ where: { id: second.id }, data: { signingOrder: 2 } });

    const refused = await markOpened(request, second.token);
    expect((await refused.json()).result.data.json).toEqual({ isOpened: false });
    expect(await readStatusOf(second.id)).toBe('NOT_OPENED');

    // Field calls do not check the signing turn; the log must still show "opened" first.
    const signed = await signField(request, second.token, 'OutOfTurn/1.0');
    expect(signed.ok(), await signed.text()).toBeTruthy();

    const [opened] = await logsOf(envelopeId, second.id, 'DOCUMENT_OPENED');
    const inserted = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'DOCUMENT_FIELD_INSERTED' },
    });

    expect(opened.userAgent).toBe('OutOfTurn/1.0');
    expect(opened.createdAt.getTime()).toBeLessThanOrEqual(inserted.createdAt.getTime());
  });

  test('a wrong token marks nothing, a token marks only its own recipient, and the call is rate limited', async ({
    request,
  }) => {
    const { envelopeId, recipients } = await seedDocument(request, 2);
    const [first, second] = recipients;

    const wrong = await markOpened(request, `${first.token}x`);
    expect(wrong.ok()).toBe(false);
    expect(await readStatusOf(first.id)).toBe('NOT_OPENED');

    const own = await markOpened(request, first.token);
    expect(own.ok(), await own.text()).toBeTruthy();
    expect(await readStatusOf(first.id)).toBe('OPENED');
    expect(await readStatusOf(second.id)).toBe('NOT_OPENED');
    expect(await logsOf(envelopeId, second.id, 'DOCUMENT_OPENED')).toHaveLength(0);

    const statuses: number[] = [];

    for (let call = 0; call < 12; call++) {
      statuses.push((await markOpened(request, second.token)).status());
    }

    expect(statuses).toContain(429);
    expect(await logsOf(envelopeId, second.id, 'DOCUMENT_OPENED')).toHaveLength(1);
  });

  test('a recipient the page would not show the document to is not marked', async ({ request }) => {
    const { recipients } = await seedDocument(request, 3);
    const [needsAccount, rejected, expired] = recipients;
    const { user: accountHolder } = await seedUser();

    await prisma.recipient.update({
      where: { id: needsAccount.id },
      data: { email: accountHolder.email, authOptions: { accessAuth: ['ACCOUNT'], actionAuth: [] } },
    });
    await prisma.recipient.update({ where: { id: rejected.id }, data: { signingStatus: 'REJECTED' } });
    await prisma.recipient.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });

    const accountResponse = await markOpened(request, needsAccount.token);
    expect(accountResponse.status()).toBe(401);

    for (const recipient of [rejected, expired]) {
      const response = await markOpened(request, recipient.token);
      expect(response.ok(), await response.text()).toBeTruthy();
      expect((await response.json()).result.data.json).toEqual({ isOpened: false });
    }

    for (const recipient of recipients) {
      expect(await readStatusOf(recipient.id)).toBe('NOT_OPENED');
    }
  });

  test('a two-signer run completes and the certificate gives each signer the real open', async ({
    browser,
    request,
  }) => {
    const { envelopeId, recipients, documentId } = await seedDocument(request, 2);
    const [first, second] = recipients;

    for (const recipient of recipients) {
      await scannerFetch(request, `/sign/${recipient.token}`);
    }

    const scannedAt = new Map<number, number>();

    for (const recipient of recipients) {
      const [viewed] = await logsOf(envelopeId, recipient.id, 'DOCUMENT_VIEWED');
      scannedAt.set(recipient.id, viewed.createdAt.getTime());
    }

    await new Promise((resolve) => setTimeout(resolve, 1500));

    const { context, page } = await openInBrowser(browser, `/sign/${first.token}`);
    await moveMouse(page);
    await expect.poll(async () => await readStatusOf(first.id), { timeout: 10_000 }).toBe('OPENED');

    expect((await signField(page.request, first.token)).ok()).toBeTruthy();
    const firstComplete = await trpcPost(page.request, 'recipient.completeDocumentWithToken', {
      token: first.token,
      documentId,
    });
    expect(firstComplete.ok(), await firstComplete.text()).toBeTruthy();
    await context.close();

    const secondUserAgent = 'SecondSigner/2.0';
    expect((await signField(request, second.token, secondUserAgent)).ok()).toBeTruthy();
    const secondComplete = await trpcPost(
      request,
      'recipient.completeDocumentWithToken',
      { token: second.token, documentId },
      secondUserAgent,
    );
    expect(secondComplete.ok(), await secondComplete.text()).toBeTruthy();

    await expect
      .poll(async () => (await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).status, {
        timeout: 60_000,
      })
      .toBe('COMPLETED');

    const certificate = await getDocumentCertificateAuditLogs({ envelopeId });

    for (const recipient of recipients) {
      const opened = certificate.DOCUMENT_OPENED.filter((log) => log.data.recipientId === recipient.id);
      expect(opened).toHaveLength(1);
      expect(opened[0].createdAt.getTime()).toBeGreaterThan((scannedAt.get(recipient.id) ?? 0) + 1000);
      expect(opened[0].userAgent).not.toBe(SCANNER_USER_AGENT);
    }

    const secondOpened = certificate.DOCUMENT_OPENED.find((log) => log.data.recipientId === second.id);
    expect(secondOpened?.userAgent).toBe(secondUserAgent);
  });

  test('the embed signing page behaves the same', async ({ browser, request }) => {
    const { envelopeId, recipients } = await seedDocument(request);
    const [recipient] = recipients;

    await scannerFetch(request, `/embed/sign/${recipient.token}`);
    expect(await readStatusOf(recipient.id)).toBe('NOT_OPENED');
    expect(await logsOf(envelopeId, recipient.id, 'DOCUMENT_VIEWED')).toHaveLength(1);

    const { context, page } = await openInBrowser(browser, `/embed/sign/${recipient.token}`);

    await page.waitForTimeout(4000);
    expect(await readStatusOf(recipient.id)).toBe('NOT_OPENED');

    await moveMouse(page);
    await expect.poll(async () => await readStatusOf(recipient.id), { timeout: 10_000 }).toBe('OPENED');
    expect(await logsOf(envelopeId, recipient.id, 'DOCUMENT_OPENED')).toHaveLength(1);

    await context.close();
  });
});

test.describe('switch off', () => {
  test.skip(IS_SWITCH_ON, 'needs an app started without NEXT_PRIVATE_ST_OPENED_BY_SIGNER=true');

  test('a plain fetch of the link marks "opened", as upstream does', async ({ request }) => {
    const { envelopeId, recipients } = await seedDocument(request);
    const [recipient] = recipients;

    await scannerFetch(request, `/sign/${recipient.token}`);

    expect(await readStatusOf(recipient.id)).toBe('OPENED');

    const opened = await logsOf(envelopeId, recipient.id, 'DOCUMENT_OPENED');
    expect(opened).toHaveLength(1);
    expect(opened[0].userAgent).toBe(SCANNER_USER_AGENT);

    const [viewed] = await logsOf(envelopeId, recipient.id, 'DOCUMENT_VIEWED');
    expect(viewed.data).not.toHaveProperty('linkRequestOnly');
  });
});
