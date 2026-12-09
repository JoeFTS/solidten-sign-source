import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { prisma } from '@documenso/prisma';
import { DocumentStatus, RecipientRole } from '@documenso/prisma/client';
import { seedUser } from '@documenso/prisma/seed/users';
import type {
  TCreateEnvelopePayload,
  TCreateEnvelopeResponse,
} from '@documenso/trpc/server/envelope-router/create-envelope.types';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, request as playwrightRequest, test } from '@playwright/test';

import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

/**
 * Solid Ten Sign: confidential documents need an emailed code and expire; deleted documents close
 * every recipient link (12/8).
 *
 * The code tests read the mail sink (Mailpit), so they need E2E_MAIL_SINK_URL. With
 * E2E_CONF_ACCESS_SHOTS=<folder> the tests also save the screenshots there.
 */

test.describe.configure({ mode: 'serial', timeout: 240_000 });
test.use({ deviceScaleFactor: 2 });

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();
const API_URL = `${WEBAPP_BASE_URL}/api/v2-beta`;
const MAIL_SINK_URL = process.env.E2E_MAIL_SINK_URL;
const SHOTS_DIR = process.env.E2E_CONF_ACCESS_SHOTS;
const TITLE = 'Confidential Settlement Agreement';
const CODE_SUBJECT = `Your code for ${TITLE}`;
const COMPLETED_SUBJECT = 'Signing Complete!';
const DAY_MS = 24 * 60 * 60 * 1000;

const examplePdf = fs.readFileSync(path.join(__dirname, '../../../../assets/example.pdf'));

const uniqueEmail = (tag: string) => `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

const shot = async (page: Page, name: string) => {
  if (!SHOTS_DIR) {
    return;
  }

  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, name), fullPage: true });
};

const createOwner = async () => {
  const { user, team } = await seedUser({ isPersonalOrganisation: false });
  const { token } = await createApiToken({
    userId: user.id,
    teamId: team.id,
    tokenName: 'conf-access',
    expiresIn: null,
  });

  return { user, team, authHeaders: { Authorization: `Bearer ${token}` } };
};

type Owner = Awaited<ReturnType<typeof createOwner>>;

const createEnvelopeOk = async (
  request: APIRequestContext,
  owner: Owner,
  {
    isConfidential,
    signerEmail,
    hasSecondSigner = false,
  }: { isConfidential: boolean; signerEmail?: string; hasSecondSigner?: boolean },
) => {
  const signatureField = {
    type: 'SIGNATURE',
    fieldMeta: { type: 'signature' },
    page: 1,
    positionX: 10,
    positionY: 80,
    width: 20,
    height: 5,
  };

  const payload = {
    type: 'DOCUMENT',
    title: TITLE,
    meta: {
      distributionMethod: 'EMAIL',
      ...(isConfidential ? { emailSettings: { completedCopyLinkOnly: true } } : {}),
    },
    recipients: [
      {
        email: signerEmail ?? uniqueEmail('signer'),
        name: 'Dana Signer',
        role: RecipientRole.SIGNER,
        fields: [
          {
            type: 'SIGNATURE',
            fieldMeta: { type: 'signature' },
            page: 1,
            positionX: 10,
            positionY: 80,
            width: 20,
            height: 5,
          },
        ],
      },
      { email: uniqueEmail('cc'), name: 'Casey Copy', role: RecipientRole.CC },
      ...(hasSecondSigner
        ? [
            {
              email: uniqueEmail('second'),
              name: 'Sam Second',
              role: RecipientRole.SIGNER,
              fields: [{ ...signatureField, positionY: 60 }],
            },
          ]
        : []),
    ],
  } as TCreateEnvelopePayload;

  const formData = new FormData();
  formData.append('payload', JSON.stringify(payload));
  formData.append('files', new File([examplePdf], 'settlement.pdf', { type: 'application/pdf' }));

  const res = await request.post(`${API_URL}/envelope/create`, { headers: owner.authHeaders, multipart: formData });
  expect(res.ok(), await res.text()).toBeTruthy();

  return ((await res.json()) as TCreateEnvelopeResponse).id;
};

const trpcPost = async (request: APIRequestContext, route: string, json: Record<string, unknown>) =>
  await request.post(`${WEBAPP_BASE_URL}/api/trpc/${route}`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
    data: JSON.stringify({ json }),
  });

const trpcGet = async (request: APIRequestContext, route: string, json: Record<string, unknown>) =>
  await request.get(`${WEBAPP_BASE_URL}/api/trpc/${route}?input=${encodeURIComponent(JSON.stringify({ json }))}`, {
    headers: WEBAPP_ORIGIN_HEADERS,
  });

/**
 * Sends the envelope, signs it as the one signer, and waits for it to be sealed. The signing runs in
 * a browser of its own (`signerRequest`): signing a confidential document grants that browser the
 * signed copy for 30 minutes, which must not leak into the test's other browsers.
 */
const sendAndComplete = async (request: APIRequestContext, owner: Owner, envelopeId: string) => {
  const signerRequest = await playwrightRequest.newContext({ baseURL: WEBAPP_BASE_URL });

  const distributeRes = await request.post(`${API_URL}/envelope/distribute`, {
    headers: owner.authHeaders,
    data: { envelopeId },
  });
  expect(distributeRes.ok(), await distributeRes.text()).toBeTruthy();

  const envelope = await prisma.envelope.findUniqueOrThrow({
    where: { id: envelopeId },
    include: { recipients: { include: { fields: true } }, envelopeItems: true },
  });

  const signer = envelope.recipients.find((recipient) => recipient.role === RecipientRole.SIGNER);
  const cc = envelope.recipients.find((recipient) => recipient.role === RecipientRole.CC);

  if (!signer || !cc) {
    throw new Error('The envelope lost a recipient');
  }

  for (const field of signer.fields) {
    const res = await trpcPost(signerRequest, 'envelope.field.sign', {
      token: signer.token,
      fieldId: field.id,
      fieldValue: { type: 'SIGNATURE', value: 'Dana Signer' },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
  }

  const completeRes = await trpcPost(signerRequest, 'recipient.completeDocumentWithToken', {
    token: signer.token,
    documentId: Number(envelope.secondaryId.split('_').pop()),
  });
  expect(completeRes.ok(), await completeRes.text()).toBeTruthy();

  await expect
    .poll(async () => (await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).status, {
      timeout: 90_000,
    })
    .toBe(DocumentStatus.COMPLETED);

  const [item] = await prisma.envelopeItem.findMany({ where: { envelopeId }, include: { documentData: true } });

  return { signer, cc, item, signerRequest };
};

type Item = Awaited<ReturnType<typeof sendAndComplete>>['item'];

const fileUrls = (token: string, envelopeId: string, item: Item) => [
  `${WEBAPP_BASE_URL}/api/files/token/${token}/envelope/${envelopeId}/envelopeItem/${item.id}/dataId/${item.documentDataId}/current/item.pdf`,
  `${WEBAPP_BASE_URL}/api/files/token/${token}/envelopeItem/${item.id}/download/signed`,
  `${WEBAPP_BASE_URL}/api/files/token/${token}/envelopeItem/${item.id}`,
];

const expectNoFile = async (request: APIRequestContext, url: string, status: number) => {
  const res = await request.get(url);
  expect(res.status(), url).toBe(status);

  const body = await res.body();
  expect(body.subarray(0, 5).toString()).not.toBe('%PDF-');
};

type MailSummary = { ID: string; Subject: string; Created: string };

const findMails = async (to: string, subject: string) => {
  const res = await fetch(`${MAIL_SINK_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  const body = (await res.json()) as { messages?: MailSummary[] };

  return (body.messages ?? []).filter((mail) => mail.Subject === subject);
};

/** The code of the newest code email once there are `count` of them. */
const waitForCode = async (to: string, count: number) => {
  await expect.poll(async () => (await findMails(to, CODE_SUBJECT)).length, { timeout: 30_000 }).toBe(count);

  const [latest] = (await findMails(to, CODE_SUBJECT)).sort((a, b) => b.Created.localeCompare(a.Created));
  const message = (await (await fetch(`${MAIL_SINK_URL}/api/v1/message/${latest.ID}`)).json()) as { Text: string };
  const code = /\b(\d{6})\b/.exec(message.Text)?.[1];

  if (!code) {
    throw new Error('No code in the code email');
  }

  expect(message.Text).toContain('If you did not ask for this, you can ignore this email.');

  return { code, mailId: latest.ID };
};

const auditCount = async (envelopeId: string, type: string) =>
  await prisma.documentAuditLog.count({ where: { envelopeId, type } });

/** Grants by an entered code; the signer's own grant at signing is counted apart. */
const codeGrantCount = async (envelopeId: string) => {
  const grants = await prisma.documentAuditLog.findMany({
    where: { envelopeId, type: 'DOCUMENT_CONFIDENTIAL_ACCESS_GRANTED' },
    select: { data: true },
  });

  return grants.filter((grant) => (grant.data as { grantedBy?: string }).grantedBy !== 'SIGNING').length;
};

const enterCode = async (page: Page, code: string) => {
  await page.getByLabel('Code').fill(code);
  await page.getByRole('button', { name: 'Open the document' }).click();
};

test.describe('Solid Ten Sign: confidential documents need an emailed code; deleted documents are closed', () => {
  test('a completed confidential document needs the emailed code on every recipient path', async ({
    request,
    page,
    browser,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner, { isConfidential: true });
    const { signer, cc, item } = await sendAndComplete(request, owner, envelopeId);

    // Without the code: no bytes on any token file route, no items through tRPC.
    for (const url of fileUrls(signer.token, envelopeId, item)) {
      await expectNoFile(request, url, 403);
    }

    const itemsRes = await trpcGet(request, 'envelope.item.getManyByToken', {
      envelopeId,
      access: { type: 'recipient', token: signer.token },
    });
    expect(itemsRes.ok()).toBe(false);
    expect(await itemsRes.text()).not.toContain(item.id);

    // The signing page and the completion page both land on the code page, which sends one code.
    await page.goto(`/sign/${signer.token}`);
    await expect(page).toHaveURL(new RegExp(`/sign/${signer.token}/access$`));
    await page.goto(`/sign/${signer.token}/complete`);
    await expect(page).toHaveURL(new RegExp(`/sign/${signer.token}/access$`));
    await expect(page.getByRole('heading', { name: 'This document is confidential' })).toBeVisible();
    await expect(page.getByText(/We emailed a 6-digit code to si\*\*\*@ex\*\*\*\.com/)).toBeVisible();
    await expect(page.getByText(TITLE)).toHaveCount(0);

    const first = await waitForCode(signer.email, 1);
    await shot(page, '01-code-page.png');

    // A reload while the code is valid sends nothing new.
    await page.reload();
    await expect(page.getByLabel('Code')).toBeVisible();
    await page.waitForTimeout(3_000);
    expect(await findMails(signer.email, CODE_SUBJECT)).toHaveLength(1);

    // Five wrong codes lock this code; then even the right one does not work.
    const wrong = first.code === '000000' ? '111111' : '000000';

    for (let i = 1; i <= 4; i++) {
      await enterCode(page, wrong);
      await expect(page.getByText(`You have ${5 - i} tries left with this code.`)).toBeVisible();
    }

    await enterCode(page, wrong);
    await expect(page.getByText('This code no longer works. Send a new code and try again.')).toBeVisible();
    await enterCode(page, first.code);
    await expect(page.getByText('This code no longer works. Send a new code and try again.')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/sign/${signer.token}/access$`));
    expect(await auditCount(envelopeId, 'DOCUMENT_CONFIDENTIAL_CODE_FAILED')).toBe(5);
    expect(await codeGrantCount(envelopeId)).toBe(0);

    // "Send a new code" waits out the 60 seconds since the last one.
    await page.getByRole('button', { name: 'Send a new code' }).click();
    await expect(page.getByText(/We sent a code a moment ago/)).toBeVisible();
    await prisma.confidentialAccessCode.update({
      where: { recipientId: signer.id },
      data: { sentAt: new Date(Date.now() - 61_000) },
    });
    await page.getByRole('button', { name: 'Send a new code' }).click();

    const second = await waitForCode(signer.email, 2);

    await page.goto(`${MAIL_SINK_URL}/view/${second.mailId}`);
    await expect(page.frameLocator('iframe').first().getByText(second.code)).toBeVisible();
    await shot(page, '02-code-email-in-mailpit.png');

    await page.goto(`/sign/${signer.token}/access`);
    await enterCode(page, second.code);
    await expect(page).toHaveURL(new RegExp(`/sign/${signer.token}/complete$`));
    await expect(page.getByRole('button', { name: 'Download' })).toBeVisible();
    await shot(page, '03-completed-page-after-code.png');

    // The code is used up: entering it again in another browser does nothing.
    const verifyAgain = await request.post(`${WEBAPP_BASE_URL}/api/files/confidential-access/${signer.token}/verify`, {
      headers: WEBAPP_ORIGIN_HEADERS,
      data: { code: second.code },
    });
    expect(await verifyAgain.json()).toEqual({ status: 'NEW_CODE_NEEDED' });

    // This browser now downloads the sealed PDF; the viewer's repeated fetches are one audit entry.
    const [viewUrl, downloadUrl] = fileUrls(signer.token, envelopeId, item);

    // A test server has no proxy in front; the header stands in for the address a proxy passes on.
    const viaProxy = { headers: { 'x-forwarded-for': '203.0.113.7' } };

    for (let i = 0; i < 3; i++) {
      const res = await page.request.get(viewUrl, viaProxy);
      expect(res.status()).toBe(200);
      expect((await res.body()).equals(Buffer.from(item.documentData.data, 'base64'))).toBe(true);
    }

    const downloadRes = await page.request.get(downloadUrl, viaProxy);
    expect(downloadRes.status()).toBe(200);
    // No browser or proxy may keep a confidential copy past the grant.
    expect(downloadRes.headers()['cache-control']).toBe('private, no-store');
    expect((await downloadRes.body()).equals(Buffer.from(item.documentData.data, 'base64'))).toBe(true);
    await page.request.get(downloadUrl, viaProxy);

    const downloads = await prisma.documentAuditLog.findMany({
      where: { envelopeId, type: 'DOCUMENT_DOWNLOADED_BY_RECIPIENT' },
    });
    expect(downloads.map((log) => (log.data as { isDownload: boolean }).isDownload).sort()).toEqual([false, true]);
    expect(downloads[0].data).toMatchObject({ recipientId: signer.id, envelopeItemId: item.id, version: 'signed' });
    expect(downloads.map((log) => log.ipAddress)).toEqual(['203.0.113.7', '203.0.113.7']);
    expect(downloads.every((log) => Boolean(log.userAgent))).toBe(true);

    // The browser's grant is for the signer's link only: the CC's link still needs its own code.
    for (const url of fileUrls(cc.token, envelopeId, item)) {
      await expectNoFile(page.request, url, 403);
    }

    // A forged cookie value under the signer's cookie name opens nothing in a fresh browser.
    const [grant] = (await page.context().cookies()).filter((cookie) => cookie.name.startsWith('st_conf_'));
    expect(grant.httpOnly).toBe(true);
    expect(grant.sameSite).toBe('Lax');

    const forged = await browser.newContext();
    await forged.addCookies([{ ...grant, value: `${Date.now() + 10 * 60 * 1000}.${'0'.repeat(64)}` }]);
    expect((await forged.request.get(viewUrl)).status()).toBe(403);
    await forged.close();

    expect(await auditCount(envelopeId, 'DOCUMENT_CONFIDENTIAL_CODE_SENT')).toBe(2);
    expect(await codeGrantCount(envelopeId)).toBe(1);

    // The owner, signed in, sees the entries in the audit log.
    await apiSignin({
      page,
      email: owner.user.email,
      redirectPath: `/t/${owner.team.url}/documents/${envelopeId}/logs`,
    });
    await expect(page.getByText(/entered the right code/).first()).toBeVisible();
    await expect(page.getByText(/downloaded the signed file/).first()).toBeVisible();
    await shot(page, '06-audit-log.png');
  });

  test('the link expires 60 days after the latest signed-copy email; a resend renews it', async ({ request, page }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner, { isConfidential: true });
    const { signer, item } = await sendAndComplete(request, owner, envelopeId);

    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(1);

    // Move the clock: completion and the signed-copy email were 61 days ago.
    const past = new Date(Date.now() - 61 * DAY_MS);
    await prisma.envelope.update({ where: { id: envelopeId }, data: { completedAt: past } });
    await prisma.documentAuditLog.updateMany({
      where: { envelopeId, type: 'EMAIL_SENT', data: { path: ['emailType'], equals: 'DOCUMENT_COMPLETED' } },
      data: { createdAt: past },
    });

    await page.goto(`/sign/${signer.token}/complete`);
    await expect(page.getByRole('heading', { name: 'This link has expired' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request a new link' })).toBeVisible();
    await shot(page, '04-expired-page.png');

    for (const url of fileUrls(signer.token, envelopeId, item)) {
      await expectNoFile(request, url, 403);
    }

    const sendRes = await request.post(`${WEBAPP_BASE_URL}/api/files/confidential-access/${signer.token}/send`, {
      headers: WEBAPP_ORIGIN_HEADERS,
    });
    expect(sendRes.status()).toBe(400);
    expect(await findMails(signer.email, CODE_SUBJECT)).toHaveLength(0);

    // The owner's own signed-in view is never affected.
    await apiSignin({ page, email: owner.user.email, redirectPath: `/sign/${signer.token}/complete` });
    await expect(page.getByRole('button', { name: 'Download' })).toBeVisible();

    // The owner's document page says the link has expired, so the owner knows to resend.
    await page.goto(`/t/${owner.team.url}/documents/${envelopeId}`);
    const badge = page.getByTestId(`recipient-confidential-link-${signer.id}`);
    await expect(badge).toHaveText('Link expired: resend');
    await expect(badge).toHaveAttribute('data-expired', 'true');
    await shot(page, '08-owner-badge-link-expired.png');

    // The owner resends the signed copy: a new completed-copy email starts the 60 days again.
    const resendRes = await request.post(`${API_URL}/envelope/recipient/resend-signed-copy`, {
      headers: owner.authHeaders,
      data: { envelopeId, recipientId: signer.id },
    });
    expect(resendRes.ok(), await resendRes.text()).toBeTruthy();
    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(2);

    await page.reload();
    await expect(badge).toHaveText('Confidential link');
    await page.context().clearCookies();

    await page.goto(`/sign/${signer.token}/complete`);
    await expect(page.getByRole('heading', { name: 'This document is confidential' })).toBeVisible();
    await waitForCode(signer.email, 1);
  });

  test('a deleted document is closed on every recipient path, also when it is not confidential', async ({
    request,
    page,
  }) => {
    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner, { isConfidential: false });
    const { signer, item } = await sendAndComplete(request, owner, envelopeId);

    // Not confidential and not deleted: the link opens without a code, as before.
    const [viewUrl, downloadUrl, inlineUrl] = fileUrls(signer.token, envelopeId, item);
    expect((await request.get(viewUrl)).status()).toBe(200);
    expect((await request.get(downloadUrl)).status()).toBe(200);
    const inlineRes = await request.get(inlineUrl);
    expect(inlineRes.status()).toBe(200);
    expect(inlineRes.headers()['cache-control']).not.toContain('public');

    const deleteRes = await request.post(`${API_URL}/envelope/delete`, {
      headers: owner.authHeaders,
      data: { envelopeId },
    });
    expect(deleteRes.ok(), await deleteRes.text()).toBeTruthy();
    expect((await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).deletedAt).not.toBeNull();

    for (const url of fileUrls(signer.token, envelopeId, item)) {
      await expectNoFile(request, url, 404);
    }

    const itemsRes = await trpcGet(request, 'envelope.item.getManyByToken', {
      envelopeId,
      access: { type: 'recipient', token: signer.token },
    });
    expect(itemsRes.ok()).toBe(false);
    expect(await itemsRes.text()).not.toContain(item.id);

    const statusRes = await trpcGet(request, 'envelope.signingStatus', { token: signer.token });
    expect(statusRes.ok()).toBe(false);

    for (const pagePath of [`/sign/${signer.token}`, `/sign/${signer.token}/complete`]) {
      await page.goto(pagePath);
      await expect(page.getByRole('heading', { name: 'This document is no longer available' })).toBeVisible();
      await expect(page.getByText('Contact the sender if you need a copy.')).toBeVisible();
      await expect(page.getByText(TITLE)).toHaveCount(0);
    }

    await shot(page, '05-deleted-document-page.png');
  });

  test('the share page of the certificate QR code refuses a confidential document', async ({ request }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const confidentialId = await createEnvelopeOk(request, owner, { isConfidential: true });
    const openId = await createEnvelopeOk(request, owner, { isConfidential: false });
    const confidential = await sendAndComplete(request, owner, confidentialId);
    const open = await sendAndComplete(request, owner, openId);

    const qrTokenOf = async (id: string) => {
      const { qrToken } = await prisma.envelope.findUniqueOrThrow({ where: { id }, select: { qrToken: true } });

      if (!qrToken) {
        throw new Error('No QR token');
      }

      return qrToken;
    };

    const confidentialQr = await qrTokenOf(confidentialId);
    const openQr = await qrTokenOf(openId);

    const openShare = await request.get(`${WEBAPP_BASE_URL}/share/${openQr}`, { maxRedirects: 0 });
    expect(openShare.status()).toBe(200);

    const confidentialShare = await request.get(`${WEBAPP_BASE_URL}/share/${confidentialQr}`, { maxRedirects: 0 });
    expect(confidentialShare.status()).toBe(302);

    // A qr_ file is never cached by a browser or proxy: the document can still be deleted.
    const openQrFile = await request.get(fileUrls(openQr, openId, open.item)[0]);
    expect(openQrFile.status()).toBe(200);
    expect(openQrFile.headers()['cache-control']).toBe('private, no-store');

    const openSignerFile = await request.get(fileUrls(open.signer.token, openId, open.item)[1]);
    expect(openSignerFile.status()).toBe(200);
    expect(openSignerFile.headers()['cache-control']).toBe('private, no-store');
    await expectNoFile(request, fileUrls(confidentialQr, confidentialId, confidential.item)[0], 404);

    // Turning the option off restores today's behaviour for that document.
    const meta = await prisma.documentMeta.findFirstOrThrow({ where: { envelope: { id: confidentialId } } });
    await prisma.documentMeta.update({
      where: { id: meta.id },
      data: { emailSettings: { ...(meta.emailSettings as object), completedCopyLinkOnly: false } },
    });

    expect(
      (await request.get(fileUrls(confidential.signer.token, confidentialId, confidential.item)[0])).status(),
    ).toBe(200);
    expect((await request.get(`${WEBAPP_BASE_URL}/share/${confidentialQr}`, { maxRedirects: 0 })).status()).toBe(200);
  });

  test('the last signer downloads the signed copy without a code; another browser still needs it', async ({
    request,
    page,
    browser,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner, { isConfidential: true });

    const distributeRes = await request.post(`${API_URL}/envelope/distribute`, {
      headers: owner.authHeaders,
      data: { envelopeId },
    });
    expect(distributeRes.ok(), await distributeRes.text()).toBeTruthy();

    const signer = await prisma.recipient.findFirstOrThrow({ where: { envelopeId, role: RecipientRole.SIGNER } });

    // The one signer signs in the browser, so their signature completes the document.
    await page.goto(`/sign/${signer.token}`);
    await page.getByTestId('signature-pad-dialog-button').click();
    await page.getByRole('tab', { name: 'Type' }).click();
    await page.getByTestId('signature-pad-type-input').fill('Dana Signer');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // The page canvas draws the field after the PDF renders; a production build can take longer,
    // so click until the field counts as filled instead of clicking once at a fixed moment.
    await expect(async () => {
      const canvasBox = await page.locator('.konva-container canvas').first().boundingBox();

      if (!canvasBox) {
        throw new Error('No canvas');
      }

      await page.mouse.click(canvasBox.x + canvasBox.width * 0.2, canvasBox.y + canvasBox.height * 0.825);
      await expect(page.getByText(/^0 Fields Remaining$/).first()).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Complete' }).first().click();
    await page.getByRole('dialog').first().getByRole('button', { name: 'Sign', exact: true }).click();

    await expect
      .poll(async () => (await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).status, {
        timeout: 90_000,
      })
      .toBe(DocumentStatus.COMPLETED);

    // Once sealed, the completion page shows the download in that browser, with no code asked.
    await page.goto(`/sign/${signer.token}/complete`);
    await expect(page).toHaveURL(new RegExp(`/sign/${signer.token}/complete$`));
    await expect(page.getByRole('button', { name: 'Download' })).toBeVisible();

    const item = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId }, include: { documentData: true } });
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Signed' }).click();
    const download = await downloadPromise;
    const bytes = fs.readFileSync(await download.path());
    expect(bytes.equals(Buffer.from(item.documentData.data, 'base64'))).toBe(true);
    await page.keyboard.press('Escape');
    await shot(page, '07-last-signer-download-without-code.png');

    expect(await findMails(signer.email, CODE_SUBJECT)).toHaveLength(0);
    expect(await codeGrantCount(envelopeId)).toBe(0);

    const signingGrant = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'DOCUMENT_CONFIDENTIAL_ACCESS_GRANTED' },
    });
    expect(signingGrant.data).toMatchObject({ recipientId: signer.id, grantedBy: 'SIGNING' });

    const downloadEntries = await prisma.documentAuditLog.findMany({
      where: { envelopeId, type: 'DOCUMENT_DOWNLOADED_BY_RECIPIENT', data: { path: ['isDownload'], equals: true } },
    });
    expect(downloadEntries).toHaveLength(1);

    // Another browser with the same link gets the code page and no file.
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await otherPage.goto(`/sign/${signer.token}/complete`);
    await expect(otherPage).toHaveURL(new RegExp(`/sign/${signer.token}/access$`));
    await expect(otherPage.getByRole('heading', { name: 'This document is confidential' })).toBeVisible();
    await shot(otherPage, '09-second-browser-code-page.png');

    for (const url of fileUrls(signer.token, envelopeId, item)) {
      await expectNoFile(other.request, url, 403);
    }

    await other.close();
  });

  test('only the request that completes the signing grants the browser; a repeat from another browser does not', async ({
    request,
    browser,
  }) => {
    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner, { isConfidential: true, hasSecondSigner: true });

    const distributeRes = await request.post(`${API_URL}/envelope/distribute`, {
      headers: owner.authHeaders,
      data: { envelopeId },
    });
    expect(distributeRes.ok(), await distributeRes.text()).toBeTruthy();

    const envelope = await prisma.envelope.findUniqueOrThrow({
      where: { id: envelopeId },
      include: { recipients: { include: { fields: true }, orderBy: { id: 'asc' } } },
    });
    const [first, second] = envelope.recipients.filter((recipient) => recipient.role === RecipientRole.SIGNER);
    const documentId = Number(envelope.secondaryId.split('_').pop());

    const signAll = async (ctx: APIRequestContext, signer: typeof first) => {
      for (const field of signer.fields) {
        const res = await trpcPost(ctx, 'envelope.field.sign', {
          token: signer.token,
          fieldId: field.id,
          fieldValue: { type: 'SIGNATURE', value: signer.name },
        });
        expect(res.ok(), await res.text()).toBeTruthy();
      }

      return await trpcPost(ctx, 'recipient.completeDocumentWithToken', { token: signer.token, documentId });
    };

    const browserA = await browser.newContext();
    const browserB = await browser.newContext();
    const browserC = await browser.newContext();

    // The first signer completes in browser A: that response carries the grant.
    const firstComplete = await signAll(browserA.request, first);
    expect(firstComplete.ok(), await firstComplete.text()).toBeTruthy();
    expect(firstComplete.headers()['set-cookie'] ?? '').toContain('st_conf_');

    // While the document is still pending, browser B repeats the call: "already signed", and no grant.
    const repeat = await trpcPost(browserB.request, 'recipient.completeDocumentWithToken', {
      token: first.token,
      documentId,
    });
    expect(repeat.ok(), await repeat.text()).toBeTruthy();
    expect(await repeat.text()).toContain('ALREADY_SIGNED');
    expect(repeat.headers()['set-cookie'] ?? '').not.toContain('st_conf_');

    const signingGrants = await prisma.documentAuditLog.findMany({
      where: {
        envelopeId,
        type: 'DOCUMENT_CONFIDENTIAL_ACCESS_GRANTED',
        data: { path: ['grantedBy'], equals: 'SIGNING' },
      },
    });
    expect(signingGrants.map((grant) => (grant.data as { recipientId: number }).recipientId)).toEqual([first.id]);

    // The second signer completes in browser C, which seals the document.
    expect((await signAll(browserC.request, second)).ok()).toBeTruthy();
    await expect
      .poll(async () => (await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).status, {
        timeout: 90_000,
      })
      .toBe(DocumentStatus.COMPLETED);

    const item = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId } });
    const firstDownload = fileUrls(first.token, envelopeId, item)[1];

    expect((await browserA.request.get(firstDownload)).status()).toBe(200);
    await expectNoFile(browserB.request, firstDownload, 403);
    // Browser C's grant is for the second signer's link only.
    await expectNoFile(browserC.request, firstDownload, 403);
    expect((await browserC.request.get(fileUrls(second.token, envelopeId, item)[1])).status()).toBe(200);

    await Promise.all([browserA.close(), browserB.close(), browserC.close()]);
  });

  test('turned on after completion, the link counts its days from then; on and off are in the audit log', async ({
    request,
    page,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner, { isConfidential: false });
    const { signer, item } = await sendAndComplete(request, owner, envelopeId);

    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(1);

    // The document completed, and its signed copy was emailed, 70 days ago.
    const longAgo = new Date(Date.now() - 70 * DAY_MS);
    await prisma.envelope.update({ where: { id: envelopeId }, data: { completedAt: longAgo } });
    await prisma.documentAuditLog.updateMany({
      where: { envelopeId, type: 'EMAIL_SENT', data: { path: ['emailType'], equals: 'DOCUMENT_COMPLETED' } },
      data: { createdAt: longAgo },
    });

    const setConfidential = async (isConfidential: boolean) => {
      const res = await request.post(`${API_URL}/envelope/update`, {
        headers: owner.authHeaders,
        data: { envelopeId, meta: { emailSettings: { completedCopyLinkOnly: isConfidential } } },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
    };

    const [, downloadUrl] = fileUrls(signer.token, envelopeId, item);
    const linkCode = async () => ((await (await request.get(downloadUrl)).json()) as { code?: string }).code;

    await setConfidential(true);

    const turnedOn = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'DOCUMENT_CONFIDENTIAL_OPTION_UPDATED' },
    });
    expect(turnedOn.data).toEqual({ isEnabled: true, documentStatus: 'COMPLETED' });
    // A team API token is logged as the team, as upstream does for every change made with it.
    expect(turnedOn.name).toBe(owner.team.name);

    // No sudden expiry: the link asks for the code, because its 60 days start now.
    expect((await request.get(downloadUrl)).status()).toBe(403);
    expect(await linkCode()).toBe('CONFIDENTIAL_CODE_REQUIRED');

    // Sending the same choice again writes nothing new.
    await setConfidential(true);
    expect(await auditCount(envelopeId, 'DOCUMENT_CONFIDENTIAL_OPTION_UPDATED')).toBe(1);

    // 61 days after it was turned on, the link has expired.
    await prisma.documentAuditLog.update({
      where: { id: turnedOn.id },
      data: { createdAt: new Date(Date.now() - 61 * DAY_MS) },
    });
    expect(await linkCode()).toBe('LINK_EXPIRED');

    // Turned off: the link opens without a code again, and that is logged too.
    await setConfidential(false);
    const res = await request.get(downloadUrl);
    expect(res.status()).toBe(200);

    const changes = await prisma.documentAuditLog.findMany({
      where: { envelopeId, type: 'DOCUMENT_CONFIDENTIAL_OPTION_UPDATED' },
      orderBy: { createdAt: 'asc' },
    });
    expect(changes.map((change) => (change.data as { isEnabled: boolean }).isEnabled)).toEqual([true, false]);

    await apiSignin({
      page,
      email: owner.user.email,
      redirectPath: `/t/${owner.team.url}/documents/${envelopeId}/logs`,
    });
    await expect(page.getByText(/made the document confidential/).first()).toBeVisible();
    await expect(page.getByText(/made the document no longer confidential/).first()).toBeVisible();
    await expect(page.getByText(/downloaded the signed file/).first()).toBeVisible();
    await shot(page, '10-audit-log-option-on-off-and-download.png');
  });

  test('a confidential file is refused, with no byte sent, when its download entry cannot be written', async ({
    request,
  }) => {
    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner, { isConfidential: true });
    const { signer, item, signerRequest } = await sendAndComplete(request, owner, envelopeId);
    const [, downloadUrl] = fileUrls(signer.token, envelopeId, item);

    // A real failure of the database write: a trigger refuses this document's download entries.
    const name = `st_test_refuse_${envelopeId.replace(/[^a-z0-9]/gi, '_')}`.toLowerCase();
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION ${name}() RETURNS trigger AS $fn$
      BEGIN
        IF NEW."type" = 'DOCUMENT_DOWNLOADED_BY_RECIPIENT' AND NEW."envelopeId" = '${envelopeId}' THEN
          RAISE EXCEPTION 'test: download entry refused';
        END IF;
        RETURN NEW;
      END
      $fn$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER ${name} BEFORE INSERT ON "DocumentAuditLog" FOR EACH ROW EXECUTE FUNCTION ${name}()`,
    );

    try {
      // The signer's own browser holds the grant from signing, so only the audit write stands in the way.
      const refused = await signerRequest.get(downloadUrl);
      expect(refused.status()).toBe(503);
      expect((await refused.body()).subarray(0, 5).toString()).not.toBe('%PDF-');
      expect(((await refused.json()) as { code: string }).code).toBe('DOWNLOAD_AUDIT_FAILED');
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "DocumentAuditLog"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${name}()`);
    }

    expect(await auditCount(envelopeId, 'DOCUMENT_DOWNLOADED_BY_RECIPIENT')).toBe(0);

    const served = await signerRequest.get(downloadUrl);
    expect(served.status()).toBe(200);
    expect(await auditCount(envelopeId, 'DOCUMENT_DOWNLOADED_BY_RECIPIENT')).toBe(1);
  });

  test("a signed-in recipient's inbox leaves out completed confidential documents", async ({ request, page }) => {
    const owner = await createOwner();
    const { user: recipientUser } = await seedUser({ isPersonalOrganisation: false });

    const confidentialId = await createEnvelopeOk(request, owner, {
      isConfidential: true,
      signerEmail: recipientUser.email,
    });
    const openId = await createEnvelopeOk(request, owner, { isConfidential: false, signerEmail: recipientUser.email });
    await sendAndComplete(request, owner, confidentialId);
    await sendAndComplete(request, owner, openId);

    await apiSignin({ page, email: recipientUser.email, redirectPath: '/inbox' });

    const inboxRes = await trpcGet(page.request, 'document.inbox.find', { status: DocumentStatus.COMPLETED });
    expect(inboxRes.ok(), await inboxRes.text()).toBeTruthy();
    const inboxText = await inboxRes.text();
    expect(inboxText).toContain(openId);
    expect(inboxText).not.toContain(confidentialId);

    const allRes = await trpcGet(page.request, 'document.inbox.find', {});
    expect(await allRes.text()).not.toContain(confidentialId);

    const countRes = await trpcGet(page.request, 'document.inbox.getCount', {});
    expect(countRes.ok(), await countRes.text()).toBeTruthy();
    expect(((await countRes.json()) as { result: { data: { json: { count: number } } } }).result.data.json.count).toBe(
      1,
    );
  });

  test('a flood of file requests on one link gets 429', async ({ request }) => {
    const token = `flood-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const url = `${WEBAPP_BASE_URL}/api/files/token/${token}/envelopeItem/nothing`;

    const statuses: number[] = [];

    // 450 requests: even when a minute boundary splits them, one minute gets more than 200.
    for (let batch = 0; batch < 18; batch++) {
      const results = await Promise.all(Array.from({ length: 25 }, async () => (await request.get(url)).status()));
      statuses.push(...results);
    }

    expect(statuses.slice(0, 150).every((status) => status === 404)).toBe(true);
    expect(statuses).toContain(429);
  });
});
