/**
 * Solid Ten Sign: audit 2, round 4 (builder b5): codes, sign-in and tokens.
 *
 * Each test is the regression case of one finding (A2-number in the title).
 */
import { createHash, randomBytes } from 'node:crypto';

import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { createEmbeddingPresignToken } from '@documenso/lib/server-only/embedding-presign/create-embedding-presign-token';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { prisma } from '@documenso/prisma';
import { seedPendingDocument } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext, Browser } from '@playwright/test';
import { expect, test } from '@playwright/test';

import { apiSeedPendingDocument } from '../fixtures/api-seeds';
import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();

test.describe.configure({ mode: 'parallel' });

const trpcPost = async (
  requestContext: APIRequestContext,
  path: string,
  input: unknown,
  headers: Record<string, string> = {},
) =>
  await requestContext.post(`${WEBAPP_BASE_URL}/api/trpc/${path}`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json', ...headers },
    data: JSON.stringify({ json: input }),
  });

const signedInContext = async (browser: Browser, email: string) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await apiSignin({ page, email });

  return { context, page, request: context.request };
};

const newestSessionOf = async (userId: number) =>
  await prisma.session.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: 'desc' } });

test('[A2-16]: an API token needs a sign-in from the last 10 minutes', async ({ browser }) => {
  const { user, team } = await seedUser();
  const device = await signedInContext(browser, user.email);

  const fresh = await trpcPost(device.request, 'apiToken.create', {
    teamId: team.id,
    tokenName: 'fresh',
    expirationDate: 'ONE_WEEK',
  });
  expect(fresh.ok()).toBe(true);

  const session = await newestSessionOf(user.id);
  await prisma.session.update({ where: { id: session.id }, data: { createdAt: new Date(Date.now() - 20 * 60_000) } });

  const stale = await trpcPost(device.request, 'apiToken.create', {
    teamId: team.id,
    tokenName: 'stale',
    expirationDate: null,
  });
  expect(stale.ok()).toBe(false);
  expect(await stale.text()).toContain('SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN');

  expect(await prisma.apiToken.count({ where: { userId: user.id, name: 'stale' } })).toBe(0);

  await device.context.close();
});

test('[A2-17]: the embed page of a version-1 document applies a recipient-level ACCOUNT rule', async ({
  browser,
  request,
}) => {
  const { user: sender, team } = await seedUser();
  const { user: signer } = await seedUser();
  const { user: intruder } = await seedUser();

  const document = await seedPendingDocument(sender, team.id, [signer], { internalVersion: 1 });
  const recipient = document.recipients[0];

  await prisma.recipient.update({
    where: { id: recipient.id },
    data: { authOptions: { accessAuth: ['ACCOUNT'], actionAuth: [] } },
  });

  const auditCount = async () =>
    await prisma.documentAuditLog.count({
      where: { envelopeId: document.id, type: { in: ['DOCUMENT_OPENED', 'DOCUMENT_VIEWED'] } },
    });

  const before = await auditCount();

  const signedOut = await request.get(`${WEBAPP_BASE_URL}/embed/sign/${recipient.token}.data`);
  expect(signedOut.status()).toBe(401);
  expect(await signedOut.text()).toContain('embed-authentication-required');

  const other = await signedInContext(browser, intruder.email);
  const asOther = await other.request.get(`${WEBAPP_BASE_URL}/embed/sign/${recipient.token}.data`);
  expect(asOther.status()).toBe(401);
  expect(await asOther.text()).not.toContain(document.title);
  await other.context.close();

  expect(await auditCount()).toBe(before);

  const owner = await signedInContext(browser, signer.email);
  const asOwner = await owner.request.get(`${WEBAPP_BASE_URL}/embed/sign/${recipient.token}.data`);
  expect(asOwner.status()).toBe(200);
  await owner.context.close();
});

test('[A2-18]: a device locked to in-person signing does not read the host record', async ({ browser, request }) => {
  const { envelope, user, team } = await apiSeedPendingDocument(request, {
    title: '[TEST] Audit2 b5 in person',
    recipients: [{ email: `in-person-${Date.now()}@test.documenso.com`, name: 'In Person Signer' }],
  });

  await prisma.user.update({ where: { id: user.id }, data: { signature: 'data:image/png;base64,A2HOSTSIG' } });

  const device = await signedInContext(browser, user.email);

  const before = await device.request.get(`${WEBAPP_BASE_URL}/api/auth/session`);
  expect(await before.text()).toContain(user.email);

  const start = await trpcPost(
    device.request,
    'inPerson.start',
    { envelopeId: envelope.id, pin: '4826', emailCodeRecipientIds: [] },
    { 'x-team-id': String(team.id) },
  );
  expect(start.ok(), await start.text()).toBe(true);
  const sessionId = (await start.json()).result.data.json.sessionId as string;

  for (const path of ['/api/auth/session', '/api/auth/session-json']) {
    const response = await device.request.get(`${WEBAPP_BASE_URL}${path}`);
    const body = await response.text();
    expect(body).not.toContain(user.email);
    expect(body).not.toContain('A2HOSTSIG');
  }

  const page = await device.request.get(`${WEBAPP_BASE_URL}/in-person/${sessionId}`);
  const html = await page.text();
  expect(html).not.toContain(user.email);
  expect(html).not.toContain('A2HOSTSIG');

  await device.context.close();
});

const createEmailLinkToken = async (userId: number) => {
  const token = randomBytes(32).toString('hex');

  await prisma.verificationToken.create({
    data: {
      identifier: 'email-link-signin',
      token: createHash('sha256').update(token).digest('hex'),
      expires: new Date(Date.now() + 15 * 60 * 1000),
      userId,
    },
  });

  return token;
};

test('[A2-26]: an emailed sign-in link does not swap the signed-in account without a choice', async ({ browser }) => {
  const { user: current } = await seedUser();
  const { user: other } = await seedUser();

  const device = await signedInContext(browser, current.email);
  const token = await createEmailLinkToken(other.id);

  const inspect = await device.request.post(`${WEBAPP_BASE_URL}/api/auth/email-link/inspect`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
    data: JSON.stringify({ token }),
  });
  expect(inspect.ok()).toBe(true);
  const shown = await inspect.json();
  expect(shown.signedInEmail).toBe(current.email);
  expect(shown.linkEmail).not.toBe(other.email);
  expect(shown.linkEmail).toContain('***@');

  const refused = await device.request.post(`${WEBAPP_BASE_URL}/api/auth/email-link/authorize`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
    data: JSON.stringify({ token }),
  });
  expect(refused.status()).toBe(409);
  expect(await refused.text()).toContain('ACCOUNT_SWITCH_REQUIRED');

  const still = await device.request.get(`${WEBAPP_BASE_URL}/api/auth/session`);
  expect(await still.text()).toContain(current.email);

  const switched = await device.request.post(`${WEBAPP_BASE_URL}/api/auth/email-link/authorize`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
    data: JSON.stringify({ token, confirmSwitch: true }),
  });
  expect(switched.status(), await switched.text()).toBe(201);

  const now = await device.request.get(`${WEBAPP_BASE_URL}/api/auth/session`);
  expect(await now.text()).toContain(other.email);

  await device.context.close();
});

test('[A2-29]: a presign token scoped to one envelope cannot create or upload', async ({ request }) => {
  const { user, team } = await seedUser();
  const { token: apiToken } = await createApiToken({
    userId: user.id,
    teamId: team.id,
    tokenName: 'a2-29',
    expiresIn: null,
  });

  const { token: scoped } = await createEmbeddingPresignToken({ apiToken, scope: 'documentId:1' });

  for (const path of ['embeddingPresign.createEmbeddingTemplate', 'embeddingPresign.createEmbeddingDocument']) {
    const response = await trpcPost(
      request,
      path,
      { title: 'Scoped', documentDataId: 'none', recipients: [] },
      { authorization: `Bearer ${scoped}` },
    );
    expect(response.ok()).toBe(false);
    expect(await response.text()).toContain('limited to one envelope');
  }

  const upload = await request.post(`${WEBAPP_BASE_URL}/api/files/upload-pdf`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, authorization: `Bearer ${scoped}` },
    multipart: { file: { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') } },
  });
  expect(upload.status()).toBe(401);

  const page = await request.get(`${WEBAPP_BASE_URL}/embed/v2/authoring/envelope/create?token=${scoped}`);
  expect(page.status()).toBe(404);

  // An unscoped token still gets past the token check (it fails later on the made-up data).
  const { token: unscoped } = await createEmbeddingPresignToken({ apiToken });
  const allowed = await trpcPost(
    request,
    'embeddingPresign.createEmbeddingTemplate',
    { title: 'Unscoped', documentDataId: 'none', recipients: [] },
    { authorization: `Bearer ${unscoped}` },
  );
  expect(await allowed.text()).not.toContain('limited to one envelope');
});
