/**
 * Solid Ten Sign: audit 2, round 4 fix-up (builder f5) after review r4.
 *
 * Each test is the regression case of one review note (A2-number in the title).
 */
import { createHash, randomBytes } from 'node:crypto';

import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { prisma } from '@documenso/prisma';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext, Browser } from '@playwright/test';
import { expect, test } from '@playwright/test';

import { apiSeedPendingDocument } from '../fixtures/api-seeds';
import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();

test.describe.configure({ mode: 'parallel' });

const JSON_HEADERS = { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' };

const trpcPost = async (
  requestContext: APIRequestContext,
  path: string,
  input: unknown,
  headers: Record<string, string> = {},
) =>
  await requestContext.post(`${WEBAPP_BASE_URL}/api/trpc/${path}`, {
    headers: { ...JSON_HEADERS, ...headers },
    data: JSON.stringify({ json: input }),
  });

const signedInContext = async (browser: Browser, email: string) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await apiSignin({ page, email });

  return { context, page, request: context.request };
};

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

test('[A2-18 review]: the email-link routes neither show nor replace the host sign-in on a locked device', async ({
  browser,
  request,
}) => {
  const {
    envelope,
    user: host,
    team,
  } = await apiSeedPendingDocument(request, {
    title: '[TEST] Audit2 f5 in person link',
    recipients: [{ email: `in-person-f5-${Date.now()}@test.documenso.com`, name: 'In Person Signer' }],
  });
  const { user: signer } = await seedUser();

  const device = await signedInContext(browser, host.email);

  const start = await trpcPost(
    device.request,
    'inPerson.start',
    { envelopeId: envelope.id, pin: '4826', emailCodeRecipientIds: [] },
    { 'x-team-id': String(team.id) },
  );
  expect(start.ok(), await start.text()).toBe(true);

  // The signer asks for a link to their own account and opens it on the locked device.
  const token = await createEmailLinkToken(signer.id);

  const inspect = await device.request.post(`${WEBAPP_BASE_URL}/api/auth/email-link/inspect`, {
    headers: JSON_HEADERS,
    data: JSON.stringify({ token }),
  });
  const inspectBody = await inspect.text();
  expect(inspect.status(), inspectBody).toBe(403);
  expect(inspectBody).toContain('IN_PERSON_DEVICE_LOCKED');
  expect(inspectBody).not.toContain(host.email);

  const authorize = await device.request.post(`${WEBAPP_BASE_URL}/api/auth/email-link/authorize`, {
    headers: JSON_HEADERS,
    data: JSON.stringify({ token, confirmSwitch: true }),
  });
  expect(authorize.status()).toBe(403);
  expect(await authorize.text()).not.toContain(host.email);

  // The link is not used up, and the device keeps the host's (locked) sign-in.
  const link = await prisma.verificationToken.findFirstOrThrow({
    where: { token: createHash('sha256').update(token).digest('hex') },
  });
  expect(link.completed).toBe(false);

  const sessions = await prisma.session.count({ where: { userId: signer.id } });
  expect(sessions).toBe(0);

  await device.context.close();
});

test('[A2-26 review]: inspect has its own budget and does not spend the sign-in budget', async ({ browser }) => {
  const { user: current } = await seedUser();
  const device = await signedInContext(browser, current.email);
  const token = await createEmailLinkToken(current.id);

  // More page loads than the sign-in budget (10 per link) allows.
  for (let i = 0; i < 11; i++) {
    const inspect = await device.request.post(`${WEBAPP_BASE_URL}/api/auth/email-link/inspect`, {
      headers: JSON_HEADERS,
      data: JSON.stringify({ token }),
    });
    expect(inspect.status()).toBe(200);
  }

  const signIn = await device.request.post(`${WEBAPP_BASE_URL}/api/auth/email-link/authorize`, {
    headers: JSON_HEADERS,
    data: JSON.stringify({ token }),
  });
  expect(signIn.status(), await signIn.text()).toBe(201);

  await device.context.close();
});

test('[A2-16 review]: the API token refusal names the API token', async ({ browser }) => {
  const { user, team } = await seedUser();
  const device = await signedInContext(browser, user.email);

  const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } });
  await prisma.session.update({ where: { id: session.id }, data: { createdAt: new Date(Date.now() - 20 * 60_000) } });

  const stale = await trpcPost(device.request, 'apiToken.create', {
    teamId: team.id,
    tokenName: 'stale-f5',
    expirationDate: 'ONE_WEEK',
  });
  expect(stale.ok()).toBe(false);
  const body = await stale.text();
  expect(body).toContain('SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN');
  expect(body).toContain('sign in again to create an API token');

  await device.context.close();
});
