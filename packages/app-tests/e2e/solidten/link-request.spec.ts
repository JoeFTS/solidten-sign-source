import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { prisma } from '@documenso/prisma';
import { DocumentStatus, RecipientRole, TeamMemberRole } from '@documenso/prisma/client';
import { seedTeamMember } from '@documenso/prisma/seed/teams';
import { seedUser } from '@documenso/prisma/seed/users';
import type {
  TCreateEnvelopePayload,
  TCreateEnvelopeResponse,
} from '@documenso/trpc/server/envelope-router/create-envelope.types';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, request as playwrightRequest, test } from '@playwright/test';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

/**
 * Solid Ten Sign: a confidential link works 60 days; after that the recipient can ask the sender
 * for a new one, and the sender approves with one button in an email, without signing in (12/9).
 *
 * Needs E2E_MAIL_SINK_URL (Mailpit). With E2E_LINK_REQUEST_SHOTS=<folder> the tests also save the
 * screenshots there.
 */

test.describe.configure({ mode: 'serial', timeout: 240_000 });
test.use({ deviceScaleFactor: 2 });

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();
const API_URL = `${WEBAPP_BASE_URL}/api/v2-beta`;
const MAIL_SINK_URL = process.env.E2E_MAIL_SINK_URL;
const SHOTS_DIR = process.env.E2E_LINK_REQUEST_SHOTS;
const TITLE = 'Confidential Lease Renewal';
const SIGNER_NAME = 'Dana Signer';
const REQUEST_SUBJECT = `${SIGNER_NAME} asked for a new link to "${TITLE}"`;
const COMPLETED_SUBJECT = 'Signing Complete!';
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
  const { user, team } = await seedUser({ isPersonalOrganisation: false });
  const { token } = await createApiToken({
    userId: user.id,
    teamId: team.id,
    tokenName: 'link-request',
    expiresIn: null,
  });

  return { user, team, authHeaders: { Authorization: `Bearer ${token}` } };
};

type Owner = Awaited<ReturnType<typeof createOwner>>;

const createEnvelopeOk = async (request: APIRequestContext, owner: Owner, { isConfidential = true } = {}) => {
  const payload = {
    type: 'DOCUMENT',
    title: TITLE,
    meta: {
      distributionMethod: 'EMAIL',
      ...(isConfidential ? { emailSettings: { completedCopyLinkOnly: true } } : {}),
    },
    recipients: [
      {
        email: uniqueEmail('signer'),
        name: SIGNER_NAME,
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
    ],
  } as TCreateEnvelopePayload;

  const formData = new FormData();
  formData.append('payload', JSON.stringify(payload));
  formData.append('files', new File([examplePdf], 'lease.pdf', { type: 'application/pdf' }));

  const res = await request.post(`${API_URL}/envelope/create`, { headers: owner.authHeaders, multipart: formData });
  expect(res.ok(), await res.text()).toBeTruthy();

  return ((await res.json()) as TCreateEnvelopeResponse).id;
};

const trpcPost = async (request: APIRequestContext, route: string, json: Record<string, unknown>) =>
  await request.post(`${WEBAPP_BASE_URL}/api/trpc/${route}`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
    data: JSON.stringify({ json }),
  });

/** Sends, signs (in a browser of its own) and waits for the seal and the signer's signed-copy email. */
const sendAndComplete = async (request: APIRequestContext, owner: Owner, envelopeId: string) => {
  const signerRequest = await playwrightRequest.newContext({ baseURL: WEBAPP_BASE_URL });

  const distributeRes = await request.post(`${API_URL}/envelope/distribute`, {
    headers: owner.authHeaders,
    data: { envelopeId },
  });
  expect(distributeRes.ok(), await distributeRes.text()).toBeTruthy();

  const envelope = await prisma.envelope.findUniqueOrThrow({
    where: { id: envelopeId },
    include: { recipients: { include: { fields: true } } },
  });
  const [signer] = envelope.recipients;

  for (const field of signer.fields) {
    const res = await trpcPost(signerRequest, 'envelope.field.sign', {
      token: signer.token,
      fieldId: field.id,
      fieldValue: { type: 'SIGNATURE', value: SIGNER_NAME },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
  }

  const completeRes = await trpcPost(signerRequest, 'recipient.completeDocumentWithToken', {
    token: signer.token,
    documentId: Number(envelope.secondaryId.split('_').pop()),
  });
  expect(completeRes.ok(), await completeRes.text()).toBeTruthy();
  await signerRequest.dispose();

  await expect
    .poll(async () => (await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).status, {
      timeout: 90_000,
    })
    .toBe(DocumentStatus.COMPLETED);

  await expect.poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 }).toBe(1);

  const [item] = await prisma.envelopeItem.findMany({ where: { envelopeId } });

  return { signer, item };
};

/** Completion and every signed-copy email to the recipients happened `days` days ago. */
const ageLink = async (envelopeId: string, days: number) => {
  const past = new Date(Date.now() - days * DAY_MS);

  await prisma.envelope.update({ where: { id: envelopeId }, data: { completedAt: past } });
  await prisma.documentAuditLog.updateMany({
    where: { envelopeId, type: 'EMAIL_SENT', data: { path: ['emailType'], equals: 'DOCUMENT_COMPLETED' } },
    data: { createdAt: past },
  });
};

/** CONFIDENTIAL_CODE_REQUIRED (open, needs the code) or LINK_EXPIRED, from the download route. */
const linkCode = async (request: APIRequestContext, token: string, itemId: string) => {
  const res = await request.get(`${WEBAPP_BASE_URL}/api/files/token/${token}/envelopeItem/${itemId}/download/signed`);

  return ((await res.json()) as { code?: string }).code;
};

type MailSummary = { ID: string; Subject: string; Created: string };

const findMails = async (to: string, subject: string) => {
  const res = await fetch(`${MAIL_SINK_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  const body = (await res.json()) as { messages?: MailSummary[] };

  return (body.messages ?? []).filter((mail) => mail.Subject === subject);
};

/** Waits for exactly `count` request emails to `to`, and returns the approval token of the newest. */
const waitForApprovalToken = async (to: string, count: number) => {
  await expect.poll(async () => (await findMails(to, REQUEST_SUBJECT)).length, { timeout: 30_000 }).toBe(count);

  const [latest] = (await findMails(to, REQUEST_SUBJECT)).sort((a, b) => b.Created.localeCompare(a.Created));
  const message = (await (await fetch(`${MAIL_SINK_URL}/api/v1/message/${latest.ID}`)).json()) as {
    Text: string;
    Attachments: unknown[];
  };

  const token = APPROVE_URL_PATTERN.exec(message.Text)?.[1];

  if (!token) {
    throw new Error('No approval link in the request email');
  }

  return { token, mailId: latest.ID, text: message.Text, attachments: message.Attachments };
};

/** A plain HTML form POST, as a browser without JavaScript sends it. */
const formPost = async (request: APIRequestContext, url: string, headers: Record<string, string> = {}) =>
  await request.post(`${WEBAPP_BASE_URL}${url}`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, ...headers },
    form: {},
    maxRedirects: 0,
  });

const auditCount = async (envelopeId: string, type: string) =>
  await prisma.documentAuditLog.count({ where: { envelopeId, type } });

const readPdfText = async (bytes: Uint8Array) => {
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  const parts: string[] = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const content = await (await pdf.getPage(pageNumber)).getTextContent();
    parts.push(content.items.map((part) => ('str' in part ? part.str : '')).join(' '));
  }

  // pdf.js splits the audit PDF's text into glyph runs; compare without any whitespace.
  return parts.join('').replace(/\s+/g, '');
};

test.beforeAll(async () => {
  // Locally every client is IP "unknown": earlier runs today must not use up the per-IP budget.
  await prisma.rateLimit.deleteMany({ where: { action: { startsWith: 'confidential.link-' } } });
});

test.describe('Solid Ten Sign: confidential link, 60 days and "Request a new link"', () => {
  test('the link works 60 days after the signed-copy email, also when the option is turned on late', async ({
    request,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner);
    const { signer, item } = await sendAndComplete(request, owner, envelopeId);

    await ageLink(envelopeId, 59);
    expect(await linkCode(request, signer.token, item.id)).toBe('CONFIDENTIAL_CODE_REQUIRED');

    await ageLink(envelopeId, 61);
    expect(await linkCode(request, signer.token, item.id)).toBe('LINK_EXPIRED');

    // Turned on 70 days after completion: the 60 days count from the turn-on.
    const lateOwner = await createOwner();
    const lateEnvelopeId = await createEnvelopeOk(request, lateOwner, { isConfidential: false });
    const late = await sendAndComplete(request, lateOwner, lateEnvelopeId);
    await ageLink(lateEnvelopeId, 70);

    const turnOn = await request.post(`${API_URL}/envelope/update`, {
      headers: lateOwner.authHeaders,
      data: { envelopeId: lateEnvelopeId, meta: { emailSettings: { completedCopyLinkOnly: true } } },
    });
    expect(turnOn.ok(), await turnOn.text()).toBeTruthy();

    const turnedOn = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId: lateEnvelopeId, type: 'DOCUMENT_CONFIDENTIAL_OPTION_UPDATED' },
    });

    for (const [days, expected] of [
      [59, 'CONFIDENTIAL_CODE_REQUIRED'],
      [61, 'LINK_EXPIRED'],
    ] as const) {
      await prisma.documentAuditLog.update({
        where: { id: turnedOn.id },
        data: { createdAt: new Date(Date.now() - days * DAY_MS) },
      });
      expect(await linkCode(request, late.signer.token, late.item.id)).toBe(expected);
    }
  });

  test('expired link: request, sender approves once from the email, the recipient gets a new 60-day link', async ({
    request,
    page,
    browser,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner);
    const { signer, item } = await sendAndComplete(request, owner, envelopeId);
    await ageLink(envelopeId, 61);

    // The expired page offers the button; nothing about the document is shown.
    await page.goto(`/sign/${signer.token}/complete`);
    await expect(page).toHaveURL(new RegExp(`/sign/${signer.token}/access$`));
    await expect(page.getByRole('heading', { name: 'This link has expired' })).toBeVisible();
    await expect(page.getByText(TITLE)).toHaveCount(0);
    await shot(page, '01-expired-page-with-button.png');

    // A POST from another site is refused before anything happens.
    const crossSite = await formPost(request, `/sign/${signer.token}/access`, { Origin: 'https://evil.example' });
    expect([400, 403]).toContain(crossSite.status());
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUESTED')).toBe(0);

    await page.getByRole('button', { name: 'Request a new link' }).click();
    await expect(
      page.getByText('We asked the sender. If they approve, you will get a new link by email.'),
    ).toBeVisible();
    await shot(page, '02-after-request.png');

    // Exactly one email, to the sender: who asked, when the link expired, the button; no attachment.
    const approval = await waitForApprovalToken(owner.user.email, 1);
    expect(approval.text).toContain(`${SIGNER_NAME} (${signer.email}) asked for a new link to the signed document`);
    expect(approval.text).toContain('Their link expired on');
    expect(approval.text).toContain('The button works once and ends in 7 days.');
    expect(approval.attachments).toHaveLength(0);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUESTED')).toBe(1);

    const stored = await prisma.confidentialLinkRequest.findFirstOrThrow({ where: { recipientId: signer.id } });
    expect(stored.approvalTokenHash).not.toContain(approval.token);
    expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBe(7 * DAY_MS);

    await page.goto(`${MAIL_SINK_URL}/view/${approval.mailId}`);
    await expect(page.frameLocator('iframe').first().getByText('Review request')).toBeVisible();
    await shot(page, '03-sender-email.png');

    // A second ask: "already requested", no second button, no second email. Then the limit.
    await page.goto(`/sign/${signer.token}/access`);
    await expect(page.getByTestId('confidential-link-already-requested')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request a new link' })).toHaveCount(0);

    const second = await formPost(request, `/sign/${signer.token}/access`);
    expect(await second.text()).toContain('You already asked for a new link.');
    const third = await formPost(request, `/sign/${signer.token}/access`);
    expect(await third.text()).toContain('You already asked for a new link.');
    const fourth = await formPost(request, `/sign/${signer.token}/access`);
    expect(await fourth.text()).toContain('You asked for a new link too often.');
    await page.waitForTimeout(2_000);
    expect(await findMails(owner.user.email, REQUEST_SUBJECT)).toHaveLength(1);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUESTED')).toBe(1);

    // The owner's badge says a new link was asked for.
    const ownerContext = await browser.newContext({ deviceScaleFactor: 2 });
    const ownerPage = await ownerContext.newPage();
    await apiSignin({
      page: ownerPage,
      email: owner.user.email,
      redirectPath: `/t/${owner.team.url}/documents/${envelopeId}`,
    });
    const badge = ownerPage.getByTestId(`recipient-confidential-link-${signer.id}`);
    await expect(badge).toHaveText('New link requested');
    await expect(badge).toHaveAttribute('data-requested', 'true');
    await shot(ownerPage, '07-owner-badge-new-link-requested.png');

    // GET (a mail scanner, or the sender reading) changes nothing.
    const approvePath = `/confidential-link/approve/${approval.token}`;
    const getRes = await request.get(`${WEBAPP_BASE_URL}${approvePath}`);
    expect(getRes.status()).toBe(200);
    expect(await getRes.text()).toContain(TITLE);
    expect(getRes.headers()['set-cookie'] ?? '').not.toMatch(/session|st_conf_/i);

    const anonymousContext = await browser.newContext({ deviceScaleFactor: 2 });
    const approvePage = await anonymousContext.newPage();
    await approvePage.goto(approvePath);
    await expect(approvePage.getByTestId('confidential-link-approve-title')).toHaveText(TITLE);
    await expect(approvePage.getByText(/si\*\*\*@ex\*\*\*\.com/)).toBeVisible();
    await shot(approvePage, '04-approve-page.png');

    expect(
      (await prisma.confidentialLinkRequest.findUniqueOrThrow({ where: { id: stored.id } })).approvedAt,
    ).toBeNull();
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(1);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(0);

    // One press: done page, no sign-in cookie, exactly one new signed-copy email.
    await approvePage.getByRole('button', { name: 'Send new link' }).click();
    await expect(approvePage.getByText(/A new link was sent to si\*\*\*@ex\*\*\*\.com\./)).toBeVisible();
    await shot(approvePage, '05-done-page.png');
    const cookieNames = (await anonymousContext.cookies()).map(({ name }) => name);
    expect(cookieNames.filter((name) => /session|st_conf_/i.test(name))).toEqual([]);

    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(2);

    const approved = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'CONFIDENTIAL_LINK_REQUEST_APPROVED' },
    });
    expect(approved.userId).toBe(owner.user.id);
    expect(approved.data).toMatchObject({ recipientId: signer.id, approvedVia: 'EMAIL_LINK' });

    // A second press, and a replay, are refused; still two emails.
    const replay = await formPost(request, approvePath);
    expect(await replay.text()).toContain('This link is no longer valid');
    await page.waitForTimeout(3_000);
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(2);

    const [newest] = (await findMails(signer.email, COMPLETED_SUBJECT)).sort((a, b) =>
      b.Created.localeCompare(a.Created),
    );
    await page.goto(`${MAIL_SINK_URL}/view/${newest.ID}`);
    await expect(page.frameLocator('iframe').first().getByText('This document is confidential')).toBeVisible();
    await shot(page, '06-recipient-new-email.png');

    // The link works again (code page), with 60 days from the new email.
    expect(await linkCode(request, signer.token, item.id)).toBe('CONFIDENTIAL_CODE_REQUIRED');
    const renewal = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'EMAIL_SENT', data: { path: ['emailType'], equals: 'DOCUMENT_COMPLETED' } },
      orderBy: { createdAt: 'desc' },
    });
    expect(Date.now() - renewal.createdAt.getTime()).toBeLessThan(5 * 60 * 1000);
    await page.goto(`/sign/${signer.token}/complete`);
    await expect(page.getByRole('heading', { name: 'This document is confidential' })).toBeVisible();

    // The owner's audit log and the audit PDF show both entries.
    await ownerPage.goto(`/t/${owner.team.url}/documents/${envelopeId}/logs`);
    await expect(
      ownerPage.getByText(`${signer.email} asked for a new link to the signed copy; the sender was asked to approve`),
    ).toBeVisible();
    await expect(
      ownerPage.getByText(
        `You approved the request for a new link from the email; a new link was sent to ${signer.email}`,
      ),
    ).toBeVisible();
    await shot(ownerPage, '08-audit-log.png');

    const pdfRes = await request.get(`${API_URL}/envelope/${envelopeId}/audit-log/download`, {
      headers: owner.authHeaders,
    });
    expect(pdfRes.ok(), await pdfRes.text()).toBeTruthy();
    const pdfText = await readPdfText(new Uint8Array(await pdfRes.body()));
    expect(pdfText).toContain('CONFIDENTIALLINKREQUESTED');
    expect(pdfText).toContain('askedforanewlinktothesignedcopy;thesenderwasaskedtoapprove');
    expect(pdfText).toContain('CONFIDENTIALLINKREQUESTAPPROVED');
    expect(pdfText).toContain('approvedtherequestforanewlinkfromtheemail');

    await ownerContext.close();
    await anonymousContext.close();
  });

  test('an approval link older than 7 days is refused; two parallel presses send one email', async ({ request }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner);
    const { signer } = await sendAndComplete(request, owner, envelopeId);
    await ageLink(envelopeId, 61);

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');
    const old = await waitForApprovalToken(owner.user.email, 1);

    // Its 7 days are over: GET and POST say "no longer valid", nothing is sent, and the recipient
    // may ask again.
    await prisma.confidentialLinkRequest.updateMany({
      where: { recipientId: signer.id },
      data: { createdAt: new Date(Date.now() - 8 * DAY_MS), expiresAt: new Date(Date.now() - DAY_MS) },
    });
    const oldPath = `/confidential-link/approve/${old.token}`;
    expect(await (await request.get(`${WEBAPP_BASE_URL}${oldPath}`)).text()).toContain('This link is no longer valid');
    expect(await (await formPost(request, oldPath)).text()).toContain('This link is no longer valid');

    // An unknown token gets the very same page.
    const unknown = await request.get(`${WEBAPP_BASE_URL}/confidential-link/approve/${'A'.repeat(43)}`);
    expect(await unknown.text()).toContain('This link is no longer valid');

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');
    const fresh = await waitForApprovalToken(owner.user.email, 2);
    const freshPath = `/confidential-link/approve/${fresh.token}`;

    const answers = await Promise.all([formPost(request, freshPath), formPost(request, freshPath)]);
    const texts = await Promise.all(answers.map(async (answer) => answer.text()));

    expect(texts.filter((text) => text.includes('A new link was sent to'))).toHaveLength(1);
    expect(texts.filter((text) => text.includes('This link is no longer valid'))).toHaveLength(1);

    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(2);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(1);
  });

  test('a deleted document offers no button and its open request cannot be approved', async ({ request, page }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner);
    const { signer } = await sendAndComplete(request, owner, envelopeId);
    await ageLink(envelopeId, 61);

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');
    const approval = await waitForApprovalToken(owner.user.email, 1);

    const deleteRes = await request.post(`${API_URL}/envelope/delete`, {
      headers: owner.authHeaders,
      data: { envelopeId },
    });
    expect(deleteRes.ok(), await deleteRes.text()).toBeTruthy();

    await page.goto(`/sign/${signer.token}/access`);
    await expect(page.getByRole('heading', { name: 'This document is no longer available' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request a new link' })).toHaveCount(0);

    const approvePath = `/confidential-link/approve/${approval.token}`;
    expect(await (await request.get(`${WEBAPP_BASE_URL}${approvePath}`)).text()).toContain(
      'This link is no longer valid',
    );
    expect(await (await formPost(request, approvePath)).text()).toContain('This link is no longer valid');

    // A request on the deleted document's link goes nowhere.
    const afterDelete = await formPost(request, `/sign/${signer.token}/access`);
    expect(afterDelete.status()).toBe(302);
    await page.waitForTimeout(3_000);
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(1);
    expect(await findMails(owner.user.email, REQUEST_SUBJECT)).toHaveLength(1);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(0);
  });

  test('a turned-off sender: the team admins are asked; the approval explains why nothing can be sent', async ({
    request,
    page,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    // The sender is a team member, not the organisation owner: when the organisation owner is
    // turned off, upstream sends no email of the organisation at all.
    const orgOwner = await createOwner();
    const admin = await seedTeamMember({ teamId: orgOwner.team.id, name: 'Alex Admin' });
    const secondAdmin = await seedTeamMember({ teamId: orgOwner.team.id, name: 'Bo Admin' });
    const senderUser = await seedTeamMember({
      teamId: orgOwner.team.id,
      name: 'Sid Sender',
      role: TeamMemberRole.MEMBER,
    });
    // A member cannot make an API token: the document is made with the owner's and handed to them.
    const envelopeId = await createEnvelopeOk(request, orgOwner);
    await prisma.envelope.update({ where: { id: envelopeId }, data: { userId: senderUser.id } });
    const owner = { ...orgOwner, user: senderUser };

    const { signer } = await sendAndComplete(request, owner, envelopeId);
    expect((await prisma.envelope.findUniqueOrThrow({ where: { id: envelopeId } })).userId).toBe(senderUser.id);
    await ageLink(envelopeId, 61);

    await prisma.user.update({ where: { id: senderUser.id }, data: { disabled: true } });

    expect(await (await formPost(request, `/sign/${signer.token}/access`)).text()).toContain('We asked the sender.');

    const approval = await waitForApprovalToken(admin.email, 1);
    await waitForApprovalToken(secondAdmin.email, 1);
    await page.waitForTimeout(2_000);
    expect(await findMails(owner.user.email, REQUEST_SUBJECT)).toHaveLength(0);

    const requested = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'CONFIDENTIAL_LINK_REQUESTED' },
    });
    expect(requested.data).toMatchObject({ notified: 'TEAM_ADMINS' });

    const approvePath = `/confidential-link/approve/${approval.token}`;
    await page.goto(approvePath);
    await expect(page.getByTestId('confidential-link-approve-sender-disabled')).toBeVisible();
    await page.getByRole('button', { name: 'Send new link' }).click();
    await expect(page.getByTestId('confidential-link-approve-refused')).toContainText(
      "The sender's account is turned off",
    );

    // Refused, so the request stays open and nothing was sent.
    expect(
      (await prisma.confidentialLinkRequest.findFirstOrThrow({ where: { recipientId: signer.id } })).approvedAt,
    ).toBeNull();
    expect(await findMails(signer.email, COMPLETED_SUBJECT)).toHaveLength(1);
    expect(await auditCount(envelopeId, 'CONFIDENTIAL_LINK_REQUEST_APPROVED')).toBe(0);

    // With the account turned on again, the admin's same button works.
    await prisma.user.update({ where: { id: owner.user.id }, data: { disabled: false } });
    await page.goto(approvePath);
    await page.getByRole('button', { name: 'Send new link' }).click();
    await expect(page.getByTestId('confidential-link-approve-done')).toBeVisible();
    await expect
      .poll(async () => (await findMails(signer.email, COMPLETED_SUBJECT)).length, { timeout: 90_000 })
      .toBe(2);

    const approved = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'CONFIDENTIAL_LINK_REQUEST_APPROVED' },
    });
    expect(approved.userId).toBe(admin.id);

    // The other admin's button closed with the approval: nothing stays "open" for the recipient.
    const rows = await prisma.confidentialLinkRequest.findMany({ where: { recipientId: signer.id } });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.filter((row) => row.approvedAt === null && row.expiresAt > new Date())).toHaveLength(0);
  });
});
