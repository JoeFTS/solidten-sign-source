import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { DOCUMENSO_ENCRYPTION_KEY } from '@documenso/lib/constants/crypto';
import { enableTwoFactorAuthentication } from '@documenso/lib/server-only/2fa/enable-2fa';
import { setupTwoFactorAuthentication } from '@documenso/lib/server-only/2fa/setup-2fa';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { symmetricDecrypt } from '@documenso/lib/universal/crypto';
import { prisma } from '@documenso/prisma';
import { DocumentStatus, FieldType, UserSecurityAuditLogType } from '@documenso/prisma/client';
import { seedPendingDocumentWithFullFields } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { base32 } from '@scure/base';
import { generateHOTP } from 'oslo/otp';

import { WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';
import { signSignaturePad } from '../fixtures/signature';

/**
 * Solid Ten Sign: every staff account must have the authenticator app (TOTP).
 *
 * Runs only against an app started with NEXT_PRIVATE_ST_REQUIRE_STAFF_2FA=true. The first test
 * checks that, so a run against an app without the switch fails loudly instead of passing.
 */

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();
const SETUP_PATH = '/settings/security';
const JSON_HEADERS = { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' };

test.describe.configure({ mode: 'serial' });

type SeededRecipient = Awaited<ReturnType<typeof seedPendingDocumentWithFullFields>>['recipients'][number];

const newDevice = async (browser: Browser) => {
  const context = await browser.newContext();
  const page = await context.newPage();

  return { context, page, request: context.request };
};

/** The emailed sign-in link, minus the mailbox: the token row the email would carry. */
const signInByEmailLink = async (request: APIRequestContext, userId: number) => {
  const token = randomBytes(32).toString('hex');

  await prisma.verificationToken.create({
    data: {
      identifier: 'email-link-signin',
      token: createHash('sha256').update(token).digest('hex'),
      expires: new Date(Date.now() + 15 * 60 * 1000),
      userId,
    },
  });

  const { twoFactorEnabled } = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const totpCode = twoFactorEnabled ? await getCurrentTotpCode(userId) : undefined;

  const response = await request.post(`${WEBAPP_BASE_URL}/api/auth/email-link/authorize`, {
    headers: JSON_HEADERS,
    data: JSON.stringify({ token, totpCode }),
  });

  expect(response.ok(), await response.text()).toBe(true);
};

const getCurrentTotpCode = async (userId: number) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });

  if (!DOCUMENSO_ENCRYPTION_KEY || !user.twoFactorSecret) {
    throw new Error('Expected encryption key and 2FA secret');
  }

  const secret = Buffer.from(symmetricDecrypt({ key: DOCUMENSO_ENCRYPTION_KEY, data: user.twoFactorSecret })).toString(
    'utf-8',
  );

  return await generateHOTP(base32.decode(secret), Math.floor(Date.now() / 30_000));
};

const enableTwoFactorInProcess = async (userId: number) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  await setupTwoFactorAuthentication({ user });
  const withSecret = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  await enableTwoFactorAuthentication({ user: withSecret, code: await getCurrentTotpCode(userId) });
};

const trpcQuery = async (request: APIRequestContext, path: string) =>
  await request.get(`${WEBAPP_BASE_URL}/api/trpc/${path}`, { headers: WEBAPP_ORIGIN_HEADERS });

const trpcMutation = async (request: APIRequestContext, path: string, json: unknown) =>
  await request.post(`${WEBAPP_BASE_URL}/api/trpc/${path}`, {
    headers: JSON_HEADERS,
    data: JSON.stringify({ json }),
  });

const authPost = async (request: APIRequestContext, path: string, json?: unknown) =>
  await request.post(`${WEBAPP_BASE_URL}/api/auth/${path}`, {
    headers: JSON_HEADERS,
    data: json === undefined ? undefined : JSON.stringify(json),
  });

/** True when a held-for-setup refusal: 403 with the TWO_FACTOR_SETUP_REQUIRED code in the body. */
const expectSetupRequired = async (response: Awaited<ReturnType<APIRequestContext['get']>>, what: string) => {
  const body = await response.text();

  expect(response.status(), `${what}: ${body}`).toBe(403);
  expect(body, what).toContain('TWO_FACTOR_SETUP_REQUIRED');
};

const downloadOriginal = async (request: APIRequestContext, envelopeId: string, itemId: string) =>
  await request.get(`${WEBAPP_BASE_URL}/api/files/envelope/${envelopeId}/envelopeItem/${itemId}/download/original`);

/** Runs the embed popup hand-off and returns where `/complete` sent the popup. */
const runEmbedHandoff = async (request: APIRequestContext) => {
  const start = await request.post(`${WEBAPP_BASE_URL}/api/auth/embed/start`, {
    headers: JSON_HEADERS,
    data: JSON.stringify({ nonce: randomUUID(), provider: 'account' }),
  });

  expect(start.ok(), await start.text()).toBe(true);

  const { returnTo } = (await start.json()) as { returnTo: string };
  const complete = await request.get(`${WEBAPP_BASE_URL}${returnTo}`, { maxRedirects: 0 });

  return complete.headers().location ?? '';
};

const seedStaffDocument = async () => {
  const { user, team } = await seedUser();
  const { user: signer } = await seedUser();

  const { document, recipients } = await seedPendingDocumentWithFullFields({
    owner: user,
    teamId: team.id,
    recipients: [signer],
  });

  const item = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId: document.id } });

  return { user, team, document, item, recipient: recipients[0] };
};

const completeSigning = async (page: Page, recipient: SeededRecipient) => {
  const signUrl = `/sign/${recipient.token}`;

  await page.goto(signUrl);
  await expect(page.getByRole('heading', { name: 'Sign Document' })).toBeVisible();

  await signSignaturePad(page);

  for (const field of recipient.fields) {
    await page.locator(`#field-${field.id}`).getByRole('button').click();

    if (field.type === FieldType.TEXT) {
      await page.locator('#custom-text').fill('TEXT');
      await page.getByRole('button', { name: 'Save' }).click();
    }

    await expect(page.locator(`#field-${field.id}`)).toHaveAttribute('data-inserted', 'true');
  }

  await page.getByRole('button', { name: 'Complete' }).click();
  await page.getByRole('button', { name: 'Sign' }).click();
  await page.waitForURL(`${signUrl}/complete`);
};

test('[STAFF-2FA 1+2]: an account without TOTP is held at setup, and after setup the same session works', async ({
  browser,
}) => {
  const { user, document, item } = await seedStaffDocument();
  const device = await newDevice(browser);

  await signInByEmailLink(device.request, user.id);

  // 1. Held: lands on the setup page, everything else is refused.
  await device.page.goto(`${WEBAPP_BASE_URL}/`);
  await device.page.waitForURL(`**${SETUP_PATH}`);
  await expect(device.page.getByTestId('staff-2fa-setup-notice')).toBeVisible();

  await device.page.goto(`${WEBAPP_BASE_URL}/dashboard`);
  await device.page.waitForURL(`**${SETUP_PATH}`);

  for (const subPage of ['passkeys', 'sessions', 'activity', 'linked-accounts']) {
    await device.page.goto(`${WEBAPP_BASE_URL}${SETUP_PATH}/${subPage}`);
    await device.page.waitForURL(`**${SETUP_PATH}`);
  }

  await expectSetupRequired(
    await trpcQuery(device.request, 'organisation.internal.getOrganisationSession'),
    'tRPC data call',
  );

  expect((await downloadOriginal(device.request, document.id, item.id)).status(), 'file download').not.toBe(200);

  expect(await runEmbedHandoff(device.request), 'embed hand-off').toContain('status=error');
  expect(await prisma.session.count({ where: { userId: user.id, isEmbed: true } })).toBe(0);

  const sessionId = (await prisma.session.findFirstOrThrow({ where: { userId: user.id } })).id;

  // 2. Set up TOTP on the page, in the same session.
  await device.page.goto(`${WEBAPP_BASE_URL}${SETUP_PATH}`);
  await device.page.getByRole('button', { name: 'Enable 2FA' }).click();

  const dialog = device.page.getByRole('dialog');
  await expect(dialog.getByText('Enable Authenticator App')).toBeVisible();

  await dialog.locator('input').first().click();
  await device.page.keyboard.type(await getCurrentTotpCode(user.id));
  await dialog.getByRole('button', { name: 'Enable 2FA' }).click();

  await expect(dialog.getByText('Backup codes')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();

  await expect(device.page.getByTestId('staff-2fa-setup-notice')).toHaveCount(0);
  expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabled).toBe(true);
  expect(await prisma.session.count({ where: { id: sessionId } }), 'the current session survives').toBe(1);

  await device.page.goto(`${WEBAPP_BASE_URL}/`);
  await expect(device.page).not.toHaveURL(new RegExp(`${SETUP_PATH}$`));
  await expect(device.page.getByRole('link', { name: 'Documents' }).first()).toBeVisible();

  expect((await trpcQuery(device.request, 'organisation.internal.getOrganisationSession')).status()).toBe(200);
  expect((await downloadOriginal(device.request, document.id, item.id)).status()).toBe(200);
  expect(await runEmbedHandoff(device.request)).toContain('status=ok');

  await device.context.close();
});

test('[STAFF-2FA 3]: turning the second factor off is refused, in the UI and by a direct request', async ({
  browser,
}) => {
  const { user } = await seedUser();
  await enableTwoFactorInProcess(user.id);

  const device = await newDevice(browser);
  await signInByEmailLink(device.request, user.id);

  await device.page.goto(`${WEBAPP_BASE_URL}${SETUP_PATH}`);
  await expect(device.page.getByTestId('staff-2fa-required-note')).toBeVisible();
  await expect(device.page.getByRole('button', { name: 'Disable 2FA' })).toHaveCount(0);
  await expect(device.page.getByRole('button', { name: 'View Codes' })).toBeVisible();

  for (const path of ['two-factor/disable', 'email-password/2fa/disable']) {
    const response = await authPost(device.request, path, { totpCode: await getCurrentTotpCode(user.id) });
    const body = await response.text();

    expect(response.status(), `${path}: ${body}`).toBe(403);
    expect(body).toContain('TWO_FACTOR_DISABLE_NOT_ALLOWED');
  }

  expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabled).toBe(true);

  const codes = await authPost(device.request, 'two-factor/view-recovery-codes', {
    token: await getCurrentTotpCode(user.id),
  });

  expect(codes.status(), await codes.text()).toBe(200);
  expect(((await codes.json()) as { backupCodes: string[] }).backupCodes.length).toBeGreaterThan(0);

  await device.context.close();
});

test('[STAFF-2FA 4]: an admin reset ends the sessions, leaves an audit record and forces setup again', async ({
  browser,
}) => {
  const { user: admin } = await seedUser({ isAdmin: true });
  await enableTwoFactorInProcess(admin.id);

  const { user: staff } = await seedUser();
  await enableTwoFactorInProcess(staff.id);

  const staffLaptop = await newDevice(browser);
  const staffPhone = await newDevice(browser);
  await signInByEmailLink(staffLaptop.request, staff.id);
  await signInByEmailLink(staffPhone.request, staff.id);

  await staffLaptop.page.goto(`${WEBAPP_BASE_URL}/`);
  await expect(staffLaptop.page).not.toHaveURL(new RegExp(`${SETUP_PATH}$`));

  const adminDevice = await newDevice(browser);
  await signInByEmailLink(adminDevice.request, admin.id);

  const before = new Date();

  const reset = await trpcMutation(adminDevice.request, 'admin.user.resetTwoFactor', { userId: staff.id });
  expect(reset.status(), await reset.text()).toBe(200);

  const after = await prisma.user.findUniqueOrThrow({ where: { id: staff.id } });
  expect(after.twoFactorEnabled).toBe(false);
  expect(after.twoFactorSecret).toBeNull();
  expect(await prisma.session.count({ where: { userId: staff.id } })).toBe(0);

  const audit = await prisma.userSecurityAuditLog.findMany({
    where: { userId: staff.id, createdAt: { gte: before } },
  });

  expect(audit.filter((entry) => entry.type === UserSecurityAuditLogType.AUTH_2FA_DISABLE)).toHaveLength(1);
  expect(audit.filter((entry) => entry.type === UserSecurityAuditLogType.SESSION_REVOKED)).toHaveLength(2);

  for (const device of [staffLaptop, staffPhone]) {
    await device.page.goto(`${WEBAPP_BASE_URL}/dashboard`);
    await device.page.waitForURL('**/signin**');
  }

  await signInByEmailLink(staffLaptop.request, staff.id);
  await staffLaptop.page.goto(`${WEBAPP_BASE_URL}/`);
  await staffLaptop.page.waitForURL(`**${SETUP_PATH}`);

  await Promise.all([staffLaptop.context.close(), staffPhone.context.close(), adminDevice.context.close()]);
});

test('[STAFF-2FA 4b]: an admin without TOTP cannot reach the admin pages or procedures', async ({ browser }) => {
  const { user: admin } = await seedUser({ isAdmin: true });
  const { user: staff } = await seedUser();

  const device = await newDevice(browser);
  await signInByEmailLink(device.request, admin.id);

  await device.page.goto(`${WEBAPP_BASE_URL}/admin`);
  await device.page.waitForURL(`**${SETUP_PATH}`);

  await expectSetupRequired(
    await trpcMutation(device.request, 'admin.user.resetTwoFactor', { userId: staff.id }),
    'admin procedure',
  );

  await device.context.close();
});

test('[STAFF-2FA 5]: a passkey account without TOTP is held at the setup page too', async ({ browser }) => {
  const { user } = await seedUser();

  // Passkey only: no password, one passkey, no TOTP. Sessions carry no sign-in method, so the
  // session is made through the email link; a passkey sign-in creates the same row.
  await prisma.user.update({ where: { id: user.id }, data: { password: null } });
  await prisma.passkey.create({
    data: {
      userId: user.id,
      name: 'staff-2fa passkey',
      credentialId: Buffer.from(`staff-2fa-${randomUUID()}`),
      credentialPublicKey: Buffer.from('staff-2fa-key'),
      counter: 0,
      credentialDeviceType: 'singleDevice',
      credentialBackedUp: false,
      transports: [],
    },
  });

  const device = await newDevice(browser);
  await signInByEmailLink(device.request, user.id);

  await device.page.goto(`${WEBAPP_BASE_URL}/`);
  await device.page.waitForURL(`**${SETUP_PATH}`);
  await expect(device.page.getByTestId('staff-2fa-setup-notice')).toBeVisible();

  await expectSetupRequired(await trpcQuery(device.request, 'auth.passkey.find'), 'passkey list');

  await device.context.close();
});

test('[STAFF-2FA 6]: a signer completes by link, signed out and next to a held staff session', async ({ browser }) => {
  const signedOut = await seedStaffDocument();
  const signerDevice = await newDevice(browser);

  await completeSigning(signerDevice.page, signedOut.recipient);
  await signerDevice.context.close();

  const sharedBrowser = await seedStaffDocument();
  const shared = await newDevice(browser);

  await signInByEmailLink(shared.request, sharedBrowser.user.id);
  await shared.page.goto(`${WEBAPP_BASE_URL}/`);
  await shared.page.waitForURL(`**${SETUP_PATH}`);

  await completeSigning(shared.page, sharedBrowser.recipient);
  await shared.context.close();

  for (const { document } of [signedOut, sharedBrowser]) {
    await expect
      .poll(async () => (await prisma.envelope.findUniqueOrThrow({ where: { id: document.id } })).status, {
        timeout: 30_000,
      })
      .toBe(DocumentStatus.COMPLETED);
  }
});

test('[STAFF-2FA 7]: API tokens of an account without TOTP keep working (API v1 and v2)', async ({ request }) => {
  const { user, team } = await seedUser();

  const { token } = await createApiToken({
    userId: user.id,
    teamId: team.id,
    tokenName: 'staff-2fa',
    expiresIn: null,
  });

  const v2 = await request.get(`${WEBAPP_BASE_URL}/api/v2/envelope`, { headers: { Authorization: `Bearer ${token}` } });
  expect(v2.status(), await v2.text()).toBe(200);

  const v1 = await request.get(`${WEBAPP_BASE_URL}/api/v1/documents`, { headers: { Authorization: token } });
  expect(v1.status(), await v1.text()).toBe(200);
});

test('[STAFF-2FA 7b]: a held session cannot use API v2 without a token, the AI routes, nor the account routes', async ({
  browser,
}) => {
  const { user } = await seedUser();
  const device = await newDevice(browser);

  await signInByEmailLink(device.request, user.id);

  await expectSetupRequired(
    await device.request.get(`${WEBAPP_BASE_URL}/api/v2/envelope`, { headers: WEBAPP_ORIGIN_HEADERS }),
    'API v2 by session',
  );

  await expectSetupRequired(
    await device.request.post(`${WEBAPP_BASE_URL}/api/ai/detect-fields`, { headers: JSON_HEADERS, data: '{}' }),
    'AI route',
  );

  const home = await device.request.get(`${WEBAPP_BASE_URL}/`, { maxRedirects: 0 });
  expect(home.headers().location, 'the home redirect names no team').toBe(SETUP_PATH);

  await expectSetupRequired(await device.request.get(`${WEBAPP_BASE_URL}/api/auth/sessions`), 'session list');
  await expectSetupRequired(await device.request.get(`${WEBAPP_BASE_URL}/api/auth/accounts`), 'linked accounts');

  await device.context.close();
});
