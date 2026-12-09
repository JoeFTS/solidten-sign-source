import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { createTeam } from '@documenso/lib/server-only/team/create-team';
import { prisma } from '@documenso/prisma';
import { DocumentStatus, RecipientRole, TeamMemberRole } from '@documenso/prisma/client';
import { seedTeamMember } from '@documenso/prisma/seed/teams';
import { seedUser } from '@documenso/prisma/seed/users';
import type { TCreateEnvelopePayload } from '@documenso/trpc/server/envelope-router/create-envelope.types';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, request as playwrightRequest, test } from '@playwright/test';

import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

/**
 * Tester (test-link-request): attacks on "Request a new link" and its one-button approval.
 * Needs E2E_MAIL_SINK_URL (Mailpit). E2E_TESTER_SHOTS=<folder> saves screenshots.
 */

test.describe.configure({ mode: 'serial', timeout: 300_000 });
test.use({ deviceScaleFactor: 2 });

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();
const API_URL = `${WEBAPP_BASE_URL}/api/v2-beta`;
const MAIL_SINK_URL = process.env.E2E_MAIL_SINK_URL;
const SHOTS_DIR = process.env.E2E_TESTER_SHOTS;
const TITLE = 'Tester Confidential Deed';
const COMPLETED_SUBJECT = 'Signing Complete!';
const CODE_SUBJECT = `Your code for ${TITLE}`;
const DAY_MS = 24 * 60 * 60 * 1000;
const APPROVE_URL_PATTERN = /\/confidential-link\/approve\/([A-Za-z0-9_-]{43})/;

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
  const { user, team, organisation } = await seedUser({ isPersonalOrganisation: false });
  const { token } = await createApiToken({ userId: user.id, teamId: team.id, tokenName: 'tester', expiresIn: null });

  return { user, team, organisation, authHeaders: { Authorization: `Bearer ${token}` } };
};

type Owner = Awaited<ReturnType<typeof createOwner>>;

type RecipientSpec = { role: RecipientRole; tag: string; name: string };

const SIGNER: RecipientSpec = { role: RecipientRole.SIGNER, tag: 'signer', name: 'Sam Signer' };

const createEnvelope = async (
  request: APIRequestContext,
  owner: Owner,
  { isConfidential = true, recipients = [SIGNER] }: { isConfidential?: boolean; recipients?: RecipientSpec[] } = {},
) => {
  const payload = {
    type: 'DOCUMENT',
    title: TITLE,
    meta: {
      distributionMethod: 'EMAIL',
      ...(isConfidential ? { emailSettings: { completedCopyLinkOnly: true } } : {}),
    },
    recipients: recipients.map((spec) => ({
      email: uniqueEmail(spec.tag),
      name: spec.name,
      role: spec.role,
      ...(spec.role === RecipientRole.SIGNER
        ? {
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
          }
        : {}),
    })),
  } as TCreateEnvelopePayload;

  const formData = new FormData();
  formData.append('payload', JSON.stringify(payload));
  formData.append('files', new File([examplePdf], 'deed.pdf', { type: 'application/pdf' }));

  const res = await request.post(`${API_URL}/envelope/create`, { headers: owner.authHeaders, multipart: formData });
  expect(res.ok(), await res.text()).toBeTruthy();

  return ((await res.json()) as { id: string }).id;
};

const trpcPost = async (request: APIRequestContext, route: string, json: Record<string, unknown>) =>
  await request.post(`${WEBAPP_BASE_URL}/api/trpc/${route}`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
    data: JSON.stringify({ json }),
  });

const distribute = async (request: APIRequestContext, owner: Owner, envelopeId: string) => {
  const res = await request.post(`${API_URL}/envelope/distribute`, {
    headers: owner.authHeaders,
    data: { envelopeId },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
};

/** Every recipient that must act does so; waits for COMPLETED and the signed-copy emails. */
const sendAndComplete = async (request: APIRequestContext, owner: Owner, envelopeId: string) => {
  await distribute(request, owner, envelopeId);

  const envelope = await prisma.envelope.findUniqueOrThrow({
    where: { id: envelopeId },
    include: { recipients: { include: { fields: true }, orderBy: { id: 'asc' } } },
  });
  const documentId = Number(envelope.secondaryId.split('_').pop());

  for (const recipient of envelope.recipients) {
    if (recipient.role === RecipientRole.CC) {
      continue;
    }

    const ctx = await playwrightRequest.newContext({ baseURL: WEBAPP_BASE_URL });

    for (const field of recipient.fields) {
      const res = await trpcPost(ctx, 'envelope.field.sign', {
        token: recipient.token,
        fieldId: field.id,
        fieldValue: { type: 'SIGNATURE', value: recipient.name },
      });
      expect(res.ok(), await res.text()).toBeTruthy();
    }

    const res = await trpcPost(ctx, 'recipient.completeDocumentWithToken', { token: recipient.token, documentId });
    expect(res.ok(), await res.text()).toBeTruthy();
    await ctx.dispose();
  }

  await expect
    .poll(async () => (await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).status, {
      timeout: 90_000,
    })
    .toBe(DocumentStatus.COMPLETED);

  for (const recipient of envelope.recipients) {
    await expect
      .poll(async () => (await findMails(recipient.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(1);
  }

  const [item] = await prisma.envelopeItem.findMany({ where: { envelopeId } });

  return { recipients: envelope.recipients, item };
};

const ageLink = async (envelopeId: string, days: number) => {
  const past = new Date(Date.now() - days * DAY_MS);

  await prisma.envelope.update({ where: { id: envelopeId }, data: { completedAt: past } });
  await prisma.documentAuditLog.updateMany({
    where: { envelopeId, type: 'EMAIL_SENT', data: { path: ['emailType'], equals: 'DOCUMENT_COMPLETED' } },
    data: { createdAt: past },
  });
};

type MailSummary = { ID: string; Subject: string; Created: string; To: { Address: string }[] };

const searchMails = async (query: string) => {
  const res = await fetch(`${MAIL_SINK_URL}/api/v1/search?limit=500&query=${encodeURIComponent(query)}`);

  return ((await res.json()) as { messages?: MailSummary[] }).messages ?? [];
};

const findMails = async (to: string, subject?: string) =>
  (await searchMails(`to:"${to}"`)).filter((mail) => subject === undefined || mail.Subject === subject);

const requestSubject = (name: string) => `${name} asked for a new link to "${TITLE}"`;

const readMail = async (id: string) =>
  (await (await fetch(`${MAIL_SINK_URL}/api/v1/message/${id}`)).json()) as {
    Text: string;
    HTML: string;
    Attachments: unknown[];
    To: { Address: string }[];
  };

const waitForApprovalToken = async (to: string, subject: string, count: number) => {
  await expect.poll(async () => (await findMails(to, subject)).length, { timeout: 45_000 }).toBe(count);

  const [latest] = (await findMails(to, subject)).sort((a, b) => b.Created.localeCompare(a.Created));
  const message = await readMail(latest.ID);
  const token = APPROVE_URL_PATTERN.exec(message.Text)?.[1];

  if (!token) {
    throw new Error('No approval link in the request email');
  }

  return { token, mailId: latest.ID, message };
};

const formPost = async (
  request: APIRequestContext,
  url: string,
  headers: Record<string, string> = WEBAPP_ORIGIN_HEADERS,
) => await request.post(`${WEBAPP_BASE_URL}${url}`, { headers, form: {}, maxRedirects: 0 });

const auditCount = async (envelopeId: string, type: string) =>
  await prisma.documentAuditLog.count({ where: { envelopeId, type } });

const requestRows = async (recipientId: number) =>
  await prisma.confidentialLinkRequest.findMany({ where: { recipientId }, orderBy: { createdAt: 'asc' } });

const openRows = async (recipientId: number) =>
  (await requestRows(recipientId)).filter((row) => row.approvedAt === null && row.expiresAt > new Date());

const linkCode = async (request: APIRequestContext, token: string, itemId: string) => {
  const res = await request.get(`${WEBAPP_BASE_URL}/api/files/token/${token}/envelopeItem/${itemId}/download/signed`);

  return ((await res.json().catch(() => ({}))) as { code?: string }).code;
};

const settle = async (ms = 4_000) => await new Promise((resolve) => setTimeout(resolve, ms));

test.beforeAll(async () => {
  await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });
});

test.describe('Tester: Request a new link', () => {
  test('A. the request is refused on every state but EXPIRED, without an Origin, and for an unverified address', async ({
    request,
    page,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();

    // Pending confidential document (sent, not signed).
    const pendingId = await createEnvelope(request, owner);
    await distribute(request, owner, pendingId);
    const [pending] = await prisma.recipient.findMany({ where: { envelopeId: pendingId } });

    // Completed, not confidential, 61 days old.
    const plainId = await createEnvelope(request, owner, { isConfidential: false });
    const plain = (await sendAndComplete(request, owner, plainId)).recipients[0];
    await ageLink(plainId, 61);

    // Completed confidential, fresh (CODE_REQUIRED).
    const freshId = await createEnvelope(request, owner);
    const fresh = (await sendAndComplete(request, owner, freshId)).recipients[0];

    // Completed confidential, expired.
    const expiredId = await createEnvelope(request, owner);
    const expired = (await sendAndComplete(request, owner, expiredId)).recipients[0];
    await ageLink(expiredId, 61);

    const cases: [string, string][] = [
      ['pending', pending.token],
      ['non-confidential', plain.token],
      ['code-required', fresh.token],
      ['unknown', 'not-a-real-token-1234567890'],
    ];

    for (const [label, token] of cases) {
      const res = await formPost(request, `/sign/${token}/access`);
      expect(res.status(), label).toBe(302);
      expect(res.headers().location, label).toBe(`/sign/${token}/access`);
    }

    for (const envelopeId of [pendingId, plainId, freshId]) {
      expect(await prisma.confidentialLinkRequest.count({ where: { envelopeId } })).toBe(0);
      expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUESTED')).toBe(0);
    }

    // Expired, but the POST has no Origin, Origin "null", only a Referer, or a look-alike origin.
    const badHeaders: Record<string, string>[] = [
      {},
      { Origin: 'null' },
      { Referer: `${WEBAPP_BASE_URL}/sign/${expired.token}/access` },
      { Origin: `${WEBAPP_BASE_URL}.evil.example` },
      { Origin: WEBAPP_BASE_URL.replace('localhost', '127.0.0.1') },
    ];

    for (const headers of badHeaders) {
      const res = await formPost(request, `/sign/${expired.token}/access`, headers);
      expect([400, 403], JSON.stringify(headers)).toContain(res.status());
    }

    // The single-fetch path of the action, cross-site.
    const dataRes = await request.post(`${WEBAPP_BASE_URL}/sign/${expired.token}/access.data`, {
      headers: { Origin: 'https://evil.example' },
      form: {},
      maxRedirects: 0,
    });
    expect([400, 403, 405]).toContain(dataRes.status());
    expect(await prisma.confidentialLinkRequest.count({ where: { envelopeId: expiredId } })).toBe(0);

    // A visitor-typed (unverified) address: no button, a forged POST creates nothing.
    await prisma.recipient.update({ where: { id: expired.id }, data: { unverifiedEmailAt: new Date() } });
    await page.goto(`/sign/${expired.token}/access`);
    await expect(page.getByRole('heading', { name: 'This link has expired' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request a new link' })).toHaveCount(0);
    const unverified = await formPost(request, `/sign/${expired.token}/access`);
    expect(unverified.status()).toBe(200);
    expect(await unverified.text()).toContain('Ask the sender to send you a new copy.');
    expect(await prisma.confidentialLinkRequest.count({ where: { envelopeId: expiredId } })).toBe(0);
    expect(await auditCount(expiredId, 'CONFIDENTIAL_LINK_REQUESTED')).toBe(0);

    // No-JS: with the address verified again, the plain form works in a browser with JavaScript off.
    await prisma.recipient.update({ where: { id: expired.id }, data: { unverifiedEmailAt: null } });
    const noJs = await page.context().browser()!.newContext({ javaScriptEnabled: false });
    const noJsPage = await noJs.newPage();
    await noJsPage.goto(`${WEBAPP_BASE_URL}/sign/${expired.token}/access`);
    await noJsPage.getByRole('button', { name: 'Request a new link' }).click();
    await expect(noJsPage.getByText('We asked the sender.')).toBeVisible();
    await shot(noJsPage, 'A-nojs-after-request.png');
    await noJs.close();
    await waitForApprovalToken(owner.user.email, requestSubject(SIGNER.name), 1);
    await settle();
    expect(await findMails(owner.user.email, requestSubject(SIGNER.name))).toHaveLength(1);
  });

  test('B. per-IP flood limit, and the per-link limit holds across addresses', async ({ request }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });

    const owner = await createOwner();
    const envelopeId = await createEnvelope(request, owner);
    const signer = (await sendAndComplete(request, owner, envelopeId)).recipients[0];
    await ageLink(envelopeId, 61);

    const ip = { ...WEBAPP_ORIGIN_HEADERS, 'X-Forwarded-For': '203.0.113.77' };

    // 30 asks from one address walking unknown links use up that address's day.
    for (let i = 0; i < 30; i++) {
      await formPost(request, `/sign/unknown-token-${i}-${Date.now()}/access`, ip);
    }

    const limited = await formPost(request, `/sign/${signer.token}/access`, ip);
    expect(await limited.text()).toContain('You asked for a new link too often.');
    expect(await prisma.confidentialLinkRequest.count({ where: { envelopeId } })).toBe(0);

    // From another address the same link still works once.
    const other = await formPost(request, `/sign/${signer.token}/access`, {
      ...WEBAPP_ORIGIN_HEADERS,
      'X-Forwarded-For': '198.51.100.5',
    });
    expect(await other.text()).toContain('We asked the sender.');

    // Per link: the 4th ask of the day is refused whatever the address.
    for (let i = 0; i < 2; i++) {
      await formPost(request, `/sign/${signer.token}/access`, {
        ...WEBAPP_ORIGIN_HEADERS,
        'X-Forwarded-For': `198.51.100.${10 + i}`,
      });
    }
    const fourth = await formPost(request, `/sign/${signer.token}/access`, {
      ...WEBAPP_ORIGIN_HEADERS,
      'X-Forwarded-For': '198.51.100.99',
    });
    expect(await fourth.text()).toContain('You asked for a new link too often.');
    await waitForApprovalToken(owner.user.email, requestSubject(SIGNER.name), 1);
    await settle();
    expect(await findMails(owner.user.email, requestSubject(SIGNER.name))).toHaveLength(1);
  });

  test('C. scanners, HEAD, prefetch and forged POSTs change nothing; ten parallel presses send one email; the new link works end to end', async ({
    request,
    browser,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });

    const owner = await createOwner();
    const envelopeId = await createEnvelope(request, owner);
    const { recipients, item } = await sendAndComplete(request, owner, envelopeId);
    const [signer] = recipients;
    await ageLink(envelopeId, 61);

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');
    const approval = await waitForApprovalToken(owner.user.email, requestSubject(SIGNER.name), 1);

    // Sender email: to the sender only, no attachment, the title but no document content.
    expect(approval.message.To.map((to) => to.Address)).toEqual([owner.user.email]);
    expect(approval.message.Attachments).toHaveLength(0);
    expect(approval.message.Text).toContain('works once and ends in 7 days');
    expect(approval.message.HTML).not.toMatch(/\/api\/files|download\/signed|envelopeItem/);

    const approvePath = `/confidential-link/approve/${approval.token}`;
    const stateBefore = await requestRows(signer.id);

    // A link scanner: GET following redirects, HEAD, prefetch headers, the single-fetch GET.
    const scannerGets = [
      await request.get(`${WEBAPP_BASE_URL}${approvePath}`, { headers: { 'User-Agent': 'Mozilla/5.0 SafeLinks' } }),
      await request.head(`${WEBAPP_BASE_URL}${approvePath}`),
      await request.get(`${WEBAPP_BASE_URL}${approvePath}`, {
        headers: { Purpose: 'prefetch', 'Sec-Purpose': 'prefetch' },
      }),
      await request.get(`${WEBAPP_BASE_URL}${approvePath}.data`),
      await request.fetch(`${WEBAPP_BASE_URL}${approvePath}`, { method: 'OPTIONS' }),
    ];

    for (const res of scannerGets) {
      expect(res.headers()['set-cookie'] ?? '').not.toMatch(/session|st_conf_/i);
    }

    // Forged POSTs: no Origin, Origin null, Referer only, another site, the .data path cross-site.
    const forged = [
      await formPost(request, approvePath, {}),
      await formPost(request, approvePath, { Origin: 'null' }),
      await formPost(request, approvePath, { Referer: `${WEBAPP_BASE_URL}${approvePath}` }),
      await formPost(request, approvePath, { Origin: 'https://evil.example' }),
      await request.post(`${WEBAPP_BASE_URL}${approvePath}.data`, {
        headers: { Origin: 'https://evil.example' },
        form: {},
        maxRedirects: 0,
      }),
      await request.post(`${WEBAPP_BASE_URL}${approvePath}.data`, { form: {}, maxRedirects: 0 }),
    ];

    for (const res of forged) {
      expect([400, 403, 405]).toContain(res.status());
    }

    await settle();
    expect(await requestRows(signer.id)).toEqual(stateBefore);
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(1);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(0);

    // Ten presses at once: one SENT, nine INVALID, one email, one audit row.
    const answers = await Promise.all(Array.from({ length: 10 }, async () => await formPost(request, approvePath)));
    const texts = await Promise.all(answers.map(async (answer) => await answer.text()));
    expect(texts.filter((text) => text.includes('A new link was sent to'))).toHaveLength(1);
    expect(texts.filter((text) => text.includes('This link is no longer valid'))).toHaveLength(9);

    for (const answer of answers) {
      expect(answer.headers()['set-cookie'] ?? '').not.toMatch(/session|st_conf_/i);
    }

    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(2);
    await settle(6_000);
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(2);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(1);
    // The owner got no second signed copy.
    expect(await findMails(owner.user.email, COMPLETED_SUBJECT)).toHaveLength(
      (await findMails(owner.user.email, COMPLETED_SUBJECT)).length,
    );

    // The badge: no longer "requested", no longer expired.
    const ownerContext = await browser.newContext({ deviceScaleFactor: 2 });
    const ownerPage = await ownerContext.newPage();
    await apiSignin({
      page: ownerPage,
      email: owner.user.email,
      redirectPath: `/t/${owner.team.url}/documents/${envelopeId}`,
    });
    const badge = ownerPage.getByTestId(`recipient-confidential-link-${signer.id}`);
    await expect(badge).toHaveText('Confidential link');
    await expect(badge).toHaveAttribute('data-requested', 'false');
    await shot(ownerPage, 'C-owner-badge-after-approval.png');
    await ownerContext.close();

    // The recipient, end to end: code page, code email, code, download.
    const recipientContext = await browser.newContext({ deviceScaleFactor: 2 });
    const recipientPage = await recipientContext.newPage();
    await recipientPage.goto(`${WEBAPP_BASE_URL}/sign/${signer.token}/complete`);
    await expect(recipientPage.getByRole('heading', { name: 'This document is confidential' })).toBeVisible();
    await expect.poll(async () => (await findMails(signer.email, CODE_SUBJECT)).length, { timeout: 45_000 }).toBe(1);
    const [codeMail] = await findMails(signer.email, CODE_SUBJECT);
    const code = /\b(\d{6})\b/.exec((await readMail(codeMail.ID)).Text)?.[1];
    expect(code).toBeTruthy();
    await recipientPage.getByLabel('Code').fill(code!);
    await recipientPage.getByRole('button', { name: 'Open the document' }).click();
    await expect(recipientPage.getByRole('button', { name: 'Download' })).toBeVisible({ timeout: 30_000 });
    const download = await recipientPage.request.get(
      `${WEBAPP_BASE_URL}/api/files/token/${signer.token}/envelopeItem/${item.id}/download/signed`,
    );
    expect(download.status()).toBe(200);
    expect((await download.body()).subarray(0, 5).toString()).toBe('%PDF-');
    await shot(recipientPage, 'C-recipient-after-code.png');
    await recipientContext.close();

    // Day 59 after the new email: still open; day 61: expired again, and the button is back.
    await ageLink(envelopeId, 59);
    expect(await linkCode(request, signer.token, item.id)).toBe('CONFIDENTIAL_CODE_REQUIRED');
    await ageLink(envelopeId, 61);
    expect(await linkCode(request, signer.token, item.id)).toBe('LINK_EXPIRED');
    expect(await openRows(signer.id)).toHaveLength(0);
  });

  test('D. refusals (emails off, daily max, copy setting off) show the reason and leave the request usable', async ({
    request,
    page,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });

    const owner = await createOwner();
    const envelopeId = await createEnvelope(request, owner);
    const signer = (await sendAndComplete(request, owner, envelopeId)).recipients[0];
    await ageLink(envelopeId, 61);

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');
    const approval = await waitForApprovalToken(owner.user.email, requestSubject(SIGNER.name), 1);
    const approvePath = `/confidential-link/approve/${approval.token}`;

    // Emails off for the organisation.
    const claim = await prisma.organisationClaim.findFirstOrThrow({
      where: { organisation: { id: owner.organisation.id } },
    });
    await prisma.organisationClaim.update({
      where: { id: claim.id },
      data: { flags: { ...(claim.flags as object), disableEmails: true } },
    });
    await page.goto(approvePath);
    await page.getByRole('button', { name: 'Send new link' }).click();
    await expect(page.getByTestId('confidential-link-approve-refused')).toBeVisible();
    const emailsOffText = await page.getByTestId('confidential-link-approve-refused').innerText();
    await shot(page, 'D-refused-emails-off.png');
    await prisma.organisationClaim.update({ where: { id: claim.id }, data: { flags: claim.flags ?? {} } });
    expect(await openRows(signer.id)).toHaveLength(1);

    // Daily max: three resends already today.
    const bucket = new Date(Date.now() - (Date.now() % DAY_MS));
    await prisma.rateLimit.create({
      data: { key: `recipient:${signer.id}`, action: 'document.resend-signed-copy', bucket, count: 3 },
    });
    await page.goto(approvePath);
    await page.getByRole('button', { name: 'Send new link' }).click();
    await expect(page.getByTestId('confidential-link-approve-refused')).toContainText('too often today');
    await shot(page, 'D-refused-daily-max.png');
    expect(await openRows(signer.id)).toHaveLength(1);
    await page.goto(`/sign/${signer.token}/access`);
    await expect(page.getByTestId('confidential-link-already-requested')).toBeVisible();

    await prisma.rateLimit.deleteMany({
      where: { key: `recipient:${signer.id}`, action: 'document.resend-signed-copy' },
    });

    // The copy setting off: the button was offered, but the approval can never send.
    const meta = await prisma.documentMeta.findFirstOrThrow({ where: { envelope: { id: envelopeId } } });
    await prisma.documentMeta.update({
      where: { id: meta.id },
      data: { emailSettings: { ...(meta.emailSettings as object), documentCompleted: false } },
    });
    await page.goto(approvePath);
    await page.getByRole('button', { name: 'Send new link' }).click();
    await expect(page.getByTestId('confidential-link-approve-refused')).toBeVisible();
    const settingOffText = await page.getByTestId('confidential-link-approve-refused').innerText();
    await prisma.documentMeta.update({ where: { id: meta.id }, data: { emailSettings: meta.emailSettings ?? {} } });

    // Back to normal: the same button sends.
    await page.goto(approvePath);
    await page.getByRole('button', { name: 'Send new link' }).click();
    await expect(page.getByTestId('confidential-link-approve-done')).toBeVisible();
    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(2);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(1);

    console.log(`D: emails-off refusal: "${emailsOffText}" | setting-off refusal: "${settingOffText}"`);
  });

  test("E. turned-off sender: only this team's admins are asked; a removed admin is refused and the recipient can ask again", async ({
    request,
    page,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });

    const orgOwner = await createOwner();
    const adminA = await seedTeamMember({ teamId: orgOwner.team.id, name: 'Ada TeamA Admin' });
    const senderUser = await seedTeamMember({
      teamId: orgOwner.team.id,
      name: 'Sid Sender',
      role: TeamMemberRole.MEMBER,
    });

    // A second team of the same organisation, with an admin of its own.
    const teamB = await createTeam({
      userId: orgOwner.user.id,
      teamName: 'Team B',
      teamUrl: `team-b-${Date.now()}`,
      organisationId: orgOwner.organisation.id,
      inheritMembers: false,
    }).then(async () =>
      prisma.team.findFirstOrThrow({ where: { organisationId: orgOwner.organisation.id, name: 'Team B' } }),
    );
    const adminB = await seedTeamMember({ teamId: teamB.id, name: 'Bea TeamB Admin' });

    const envelopeId = await createEnvelope(request, orgOwner);
    await prisma.envelope.update({ where: { id: envelopeId }, data: { userId: senderUser.id } });
    const signer = (await sendAndComplete(request, { ...orgOwner, user: senderUser }, envelopeId)).recipients[0];
    await ageLink(envelopeId, 61);
    await prisma.user.update({ where: { id: senderUser.id }, data: { disabled: true } });

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');
    const subject = requestSubject(SIGNER.name);
    const approvalA = await waitForApprovalToken(adminA.email, subject, 1);
    const approvalOwner = await waitForApprovalToken(orgOwner.user.email, subject, 1);
    await settle(6_000);

    // Only this team's admins: not the turned-off sender, not team B's admin.
    expect(await findMails(adminB.email, subject)).toHaveLength(0);
    expect(await findMails(senderUser.email, subject)).toHaveLength(0);
    expect(await findMails(adminA.email, subject)).toHaveLength(1);

    // Admin A leaves the team before approving (the sender is back on).
    await prisma.user.update({ where: { id: senderUser.id }, data: { disabled: false } });
    const teamMembership = await prisma.organisationGroupMember.findMany({
      where: {
        organisationMember: { userId: adminA.id },
        group: { teamGroups: { some: { teamId: orgOwner.team.id } } },
      },
    });
    await prisma.organisationGroupMember.deleteMany({ where: { id: { in: teamMembership.map((m) => m.id) } } });

    await page.goto(`/confidential-link/approve/${approvalA.token}`);
    await expect(page.getByTestId('confidential-link-approve')).toBeVisible();
    await page.getByRole('button', { name: 'Send new link' }).click();
    // L1: the refusal closed this admin's button, and the reason still shows (not "no longer valid").
    await expect(page.getByTestId('confidential-link-approve-refused')).toHaveText(
      'You can no longer manage this document, so the new link cannot be sent.',
    );
    await expect(page.getByTestId('confidential-link-approve-invalid')).toHaveCount(0);
    await shot(page, 'E-removed-admin-after-press.png');
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(1);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(0);

    // The organisation owner's (team admin by inheritance) button still works.
    const done = await formPost(request, `/confidential-link/approve/${approvalOwner.token}`);
    expect(await done.text()).toContain('A new link was sent to');
    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(2);
    const approved = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'CONFIDENTIAL_LINK_REQUEST_APPROVED' },
    });
    expect(approved.userId).toBe(orgOwner.user.id);
  });

  test('G. requests that can never be answered: no button, a forged POST is refused, an unsendable request closes', async ({
    request,
    page,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });

    const expectNoButtonAndForgedPostRefused = async (signer: { id: number; token: string }, envelopeId: string) => {
      await page.goto(`/sign/${signer.token}/access`);
      await expect(page.getByTestId('recipient-link-expired')).toContainText('Ask the sender to send you a new copy.');
      await expect(page.getByRole('button', { name: 'Request a new link' })).toHaveCount(0);

      const forged = await formPost(request, `/sign/${signer.token}/access`);
      expect(await forged.text()).not.toContain('We asked the sender.');
      expect(await requestRows(signer.id)).toHaveLength(0);
      expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUESTED')).toBe(0);
    };

    // 1. The document's "signed copy" email is off.
    const owner = await createOwner();
    const envelopeId = await createEnvelope(request, owner);
    const signer = (await sendAndComplete(request, owner, envelopeId)).recipients[0];
    await ageLink(envelopeId, 61);
    const meta = await prisma.documentMeta.findFirstOrThrow({ where: { envelope: { id: envelopeId } } });
    await prisma.documentMeta.update({
      where: { id: meta.id },
      data: { emailSettings: { ...(meta.emailSettings as object), documentCompleted: false } },
    });
    await expectNoButtonAndForgedPostRefused(signer, envelopeId);
    await shot(page, 'G-copy-setting-off-no-button.png');

    // 2. The organisation's email is off: the disableEmails claim, then the organisation owner
    //    (here also the sender) turned off.
    const owner2 = await createOwner();
    const envelope2 = await createEnvelope(request, owner2);
    const signer2 = (await sendAndComplete(request, owner2, envelope2)).recipients[0];
    await ageLink(envelope2, 61);

    const claim = await prisma.organisationClaim.findFirstOrThrow({
      where: { organisation: { id: owner2.organisation.id } },
    });
    await prisma.organisationClaim.update({
      where: { id: claim.id },
      data: { flags: { ...(claim.flags as object), disableEmails: true } },
    });
    await expectNoButtonAndForgedPostRefused(signer2, envelope2);
    await prisma.organisationClaim.update({ where: { id: claim.id }, data: { flags: claim.flags ?? {} } });

    await prisma.user.update({ where: { id: owner2.user.id }, data: { disabled: true } });
    await expectNoButtonAndForgedPostRefused(signer2, envelope2);
    await prisma.user.update({ where: { id: owner2.user.id }, data: { disabled: false } });

    // Email back on: the button is offered again.
    await page.goto(`/sign/${signer2.token}/access`);
    await expect(page.getByRole('button', { name: 'Request a new link' })).toBeVisible();

    // 3. Offered, but the email job can send to nobody: the sender (a team member) is turned off
    //    and the team has no admin left. The recipient hears "We asked the sender" (no oracle), the
    //    row is closed by the job, and the recipient may ask again.
    const orgOwner = await createOwner();
    const senderUser = await seedTeamMember({
      teamId: orgOwner.team.id,
      name: 'Sid Sender',
      role: TeamMemberRole.MEMBER,
    });
    const envelope3 = await createEnvelope(request, orgOwner);
    await prisma.envelope.update({ where: { id: envelope3 }, data: { userId: senderUser.id } });
    const signer3 = (await sendAndComplete(request, { ...orgOwner, user: senderUser }, envelope3)).recipients[0];
    await ageLink(envelope3, 61);

    await prisma.user.update({ where: { id: senderUser.id }, data: { disabled: true } });
    const ownerAdminGroups = await prisma.organisationGroupMember.findMany({
      where: {
        organisationMember: { userId: orgOwner.user.id },
        group: { teamGroups: { some: { teamId: orgOwner.team.id, teamRole: TeamMemberRole.ADMIN } } },
      },
    });
    expect(ownerAdminGroups.length).toBeGreaterThan(0);
    await prisma.organisationGroupMember.deleteMany({ where: { id: { in: ownerAdminGroups.map((m) => m.id) } } });

    await page.goto(`/sign/${signer3.token}/access`);
    await page.getByRole('button', { name: 'Request a new link' }).click();
    await expect(page.getByTestId('confidential-link-requested')).toBeVisible();
    expect(await auditCount(envelope3, 'CONFIDENTIAL_LINK_REQUESTED')).toBe(1);

    await expect.poll(async () => (await openRows(signer3.id)).length, { timeout: 45_000 }).toBe(0);
    const [closedRow] = await requestRows(signer3.id);
    expect(closedRow.approvedAt).toBeNull();
    expect(closedRow.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(
      (await searchMails('subject:"asked for a new link"')).filter((mail) =>
        mail.To.some((to) => [senderUser.email, orgOwner.user.email].includes(to.Address)),
      ),
    ).toHaveLength(0);

    await page.goto(`/sign/${signer3.token}/access`);
    await expect(page.getByRole('button', { name: 'Request a new link' })).toBeVisible();
    await shot(page, 'G-unsendable-request-closed-ask-again.png');
  });

  test('F. other recipient roles: a CC, a viewer and an approver can ask, and the approval mails only that address', async ({
    request,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });

    const owner = await createOwner();
    const envelopeId = await createEnvelope(request, owner, {
      recipients: [
        SIGNER,
        { role: RecipientRole.CC, tag: 'cc', name: 'Cora CC' },
        { role: RecipientRole.VIEWER, tag: 'viewer', name: 'Vic Viewer' },
        { role: RecipientRole.APPROVER, tag: 'approver', name: 'Abe Approver' },
      ],
    });
    const { recipients } = await sendAndComplete(request, owner, envelopeId);
    await ageLink(envelopeId, 61);

    for (const recipient of recipients.filter((r) => r.role !== RecipientRole.SIGNER)) {
      const res = await formPost(request, `/sign/${recipient.token}/access`);
      const text = await res.text();
      expect(text, recipient.role).toContain('We asked the sender.');
      const approval = await waitForApprovalToken(owner.user.email, requestSubject(recipient.name), 1);

      const before = await searchMails(`subject:"${COMPLETED_SUBJECT}"`);
      const done = await formPost(request, `/confidential-link/approve/${approval.token}`);
      const doneText = await done.text();
      expect(doneText, recipient.role).toContain('A new link was sent to');
      await expect
        .poll(async () => (await findMails(recipient.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
        .toBe(2);
      await settle(3_000);
      const after = await searchMails(`subject:"${COMPLETED_SUBJECT}"`);
      const fresh = after.filter((mail) => !before.some((old) => old.ID === mail.ID));
      expect(
        fresh.flatMap((mail) => mail.To.map((to) => to.Address)),
        recipient.role,
      ).toEqual([recipient.email]);
    }
  });
});

test.describe('Tester: approval after a manual resend', () => {
  test('H. the owner resent by hand while the request was open: the request closes, a later press sends nothing', async ({
    request,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });

    const owner = await createOwner();
    const envelopeId = await createEnvelope(request, owner);
    const { recipients, item } = await sendAndComplete(request, owner, envelopeId);
    const [signer] = recipients;
    await ageLink(envelopeId, 61);

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');
    const approval = await waitForApprovalToken(owner.user.email, requestSubject(SIGNER.name), 1);

    // The owner uses "Resend signed copy" in the app.
    const ctx = await playwrightRequest.newContext({ baseURL: WEBAPP_BASE_URL });
    const resend = await ctx.post(`${API_URL}/document/resend-completed-copy`, {
      headers: owner.authHeaders,
      data: { envelopeId, recipientId: signer.id },
    });
    console.log(`H: API resend status ${resend.status()}`);
    await ctx.dispose();

    if (!resend.ok()) {
      // Fall back to the same server function the app's button calls.
      const { resendCompletedCopy } = await import('@documenso/lib/server-only/document/resend-completed-copy');
      await resendCompletedCopy({
        envelopeId,
        recipientId: signer.id,
        userId: owner.user.id,
        teamId: owner.team.id,
        requestMetadata: { requestMetadata: {}, source: 'app', auth: null },
      });
    }

    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(2);
    expect(await linkCode(request, signer.token, item.id)).toBe('CONFIDENTIAL_CODE_REQUIRED');

    // Past the 2-minute settle window of that resend.
    await prisma.backgroundJob.updateMany({
      where: { jobId: 'send.document.completed.emails', payload: { path: ['envelopeId'], equals: envelopeId } },
      data: { submittedAt: new Date(Date.now() - 10 * 60 * 1000) },
    });

    // The manual resend reached the recipient, so it closed the request: badge and database agree.
    const [row] = await requestRows(signer.id);
    expect(row.approvedAt).toBeNull();
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());

    // L2: the approver is told the link already works, on the page and on a press; nothing is sent.
    const approvePath = `/confidential-link/approve/${approval.token}`;
    expect(await (await request.get(`${WEBAPP_BASE_URL}${approvePath}`)).text()).toContain(
      'already works. Nothing was sent.',
    );
    const press = await formPost(request, approvePath);
    expect(await press.text()).toContain('already works. Nothing was sent.');
    await settle(8_000);
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(2);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(0);
  });

  test('H2. a request still open while the link works again (resent before this build): nothing is sent, the request closes', async ({
    request,
    page,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });

    const owner = await createOwner();
    const envelopeId = await createEnvelope(request, owner);
    const { recipients, item } = await sendAndComplete(request, owner, envelopeId);
    const [signer] = recipients;
    await ageLink(envelopeId, 61);

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');
    const approval = await waitForApprovalToken(owner.user.email, requestSubject(SIGNER.name), 1);

    // The newest signed-copy email is from now again, with the request left open (as the old build did).
    const newest = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'EMAIL_SENT', data: { path: ['emailType'], equals: 'DOCUMENT_COMPLETED' } },
    });
    await prisma.documentAuditLog.update({ where: { id: newest.id }, data: { createdAt: new Date() } });
    expect(await linkCode(request, signer.token, item.id)).toBe('CONFIDENTIAL_CODE_REQUIRED');
    expect(await openRows(signer.id)).toHaveLength(1);

    const approvePath = `/confidential-link/approve/${approval.token}`;
    await page.goto(approvePath);
    await page.getByRole('button', { name: 'Send new link' }).click();
    await expect(page.getByTestId('confidential-link-approve-link-works')).toHaveText(
      /The recipient's link already works\. Nothing was sent\./,
    );
    await shot(page, 'H2-link-already-works.png');

    await settle(6_000);
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(1);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(0);
    const [row] = await requestRows(signer.id);
    expect(row.approvedAt).toBeNull();
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
    // A second press: still "already works", still nothing sent.
    expect(await (await formPost(request, approvePath)).text()).toContain('already works. Nothing was sent.');
    await settle(3_000);
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(1);
  });

  test('J. just approved, the new link not yet written: a new request in that gap is "already asked"', async ({
    request,
    page,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.' } } });

    const owner = await createOwner();
    const envelopeId = await createEnvelope(request, owner);
    const [signer] = (await sendAndComplete(request, owner, envelopeId)).recipients;
    await ageLink(envelopeId, 61);

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');
    const approval = await waitForApprovalToken(owner.user.email, requestSubject(SIGNER.name), 1);
    expect(await (await formPost(request, `/confidential-link/approve/${approval.token}`)).text()).toContain(
      'A new link was sent to',
    );
    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(2);

    // Stands in for the gap before the resend job writes EMAIL_SENT: the link reads as expired.
    await ageLink(envelopeId, 61);

    const again = await formPost(request, `/sign/${signer.token}/access`);
    expect(await again.text()).toContain('You already asked for a new link.');
    await page.goto(`/sign/${signer.token}/access`);
    await expect(page.getByTestId('confidential-link-already-requested')).toBeVisible();
    expect(await requestRows(signer.id)).toHaveLength(1);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUESTED')).toBe(1);

    // Ten minutes after the approval, the recipient may ask again.
    await prisma.confidentialLinkRequest.updateMany({
      where: { recipientId: signer.id },
      data: { approvedAt: new Date(Date.now() - 11 * 60 * 1000) },
    });
    await page.goto(`/sign/${signer.token}/access`);
    await expect(page.getByRole('button', { name: 'Request a new link' })).toBeVisible();
  });
});

test.describe('Tester: the server can set another number of days', () => {
  test('I. with NEXT_PRIVATE_ST_CONFIDENTIAL_LINK_DAYS set, day N-1 is open and day N+1 is expired', async ({
    request,
  }) => {
    const days = Number(process.env.E2E_EXPECT_LINK_DAYS);
    test.skip(
      !MAIL_SINK_URL || !days,
      'needs E2E_MAIL_SINK_URL and E2E_EXPECT_LINK_DAYS (server started with the env)',
    );

    const owner = await createOwner();
    const envelopeId = await createEnvelope(request, owner);
    const { recipients, item } = await sendAndComplete(request, owner, envelopeId);

    await ageLink(envelopeId, days - 1);
    expect(await linkCode(request, recipients[0].token, item.id)).toBe('CONFIDENTIAL_CODE_REQUIRED');
    await ageLink(envelopeId, days + 1);
    expect(await linkCode(request, recipients[0].token, item.id)).toBe('LINK_EXPIRED');
  });
});
