import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { prisma } from '@documenso/prisma';
import { FieldType, TeamMemberRole } from '@documenso/prisma/client';
import { seedDraftDocument } from '@documenso/prisma/seed/documents';
import { seedTeamMember } from '@documenso/prisma/seed/teams';
import { seedUser, unseedUserByEmail } from '@documenso/prisma/seed/users';
import type { Browser, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { nanoid } from 'nanoid';

import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

/**
 * Solid Ten Sign: Reply-To = the sender, and a standard subject and message for signing emails.
 *
 * Reads the mail sink (Mailpit), so it needs E2E_MAIL_SINK_URL. The server's switches are read from
 * the same .env as this process: run once with NEXT_PRIVATE_ST_REPLY_TO_SENDER=true and
 * NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE=true (server and spec), and once with both unset, for
 * the tests that check the old behaviour. With E2E_EMAIL_DEFAULTS_SHOTS=<folder> the tests that
 * show something to Carl also save screenshots there.
 */

test.describe.configure({ mode: 'serial' });

const MAIL_SINK_URL = process.env.E2E_MAIL_SINK_URL;
const SHOTS_DIR = process.env.E2E_EMAIL_DEFAULTS_SHOTS;
const IS_REPLY_TO_SENDER_ON = process.env.NEXT_PRIVATE_ST_REPLY_TO_SENDER === 'true';
const IS_SUBJECT_WITH_TITLE_ON = process.env.NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE === 'true';

const SAMPLE_SUBJECT = 'Signature requested: {document.name}';
const SAMPLE_MESSAGE =
  'Hello {signer.name},\n\n{sender.name} at {team.name} sent you "{document.name}" to review and sign. Use the button in this email to open it.\n\nIf you have a question, reply to this email.';
const DOCUMENT_TITLE = 'Master Services Agreement - Newport Consulting';
const V2_API_BASE_URL = `${NEXT_PUBLIC_WEBAPP_URL()}/api/v2-beta`;
const examplePdfBuffer = fs.readFileSync(path.join(__dirname, '../../../../assets/example.pdf'));

const unique = (label: string) => `${label}-${nanoid(8).toLowerCase()}@example.com`;

const requireMailSink = () => test.skip(!MAIL_SINK_URL, 'E2E_MAIL_SINK_URL is not set');
const requireSwitchesOn = () =>
  test.skip(!IS_REPLY_TO_SENDER_ON || !IS_SUBJECT_WITH_TITLE_ON, 'needs both switches on (server and spec)');
const requireSwitchesOff = () =>
  test.skip(IS_REPLY_TO_SENDER_ON || IS_SUBJECT_WITH_TITLE_ON, 'needs both switches off (server and spec)');

type MailpitAddress = { Name: string; Address: string };
type MailpitSummary = { ID: string; Subject: string; ReplyTo: MailpitAddress[] };
type MailpitMessage = MailpitSummary & { From: MailpitAddress; HTML: string; Text: string };

const findMails = async (to: string) => {
  const res = await fetch(`${MAIL_SINK_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  const body = (await res.json()) as { messages?: MailpitSummary[] };

  return body.messages ?? [];
};

/** Waits for a mail to `to` whose subject matches, and returns the whole message. */
const waitForMail = async (to: string, subject: RegExp = /./, timeoutMs = 45_000): Promise<MailpitMessage> => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const found = (await findMails(to)).find((mail) => subject.test(mail.Subject));

    if (found) {
      const res = await fetch(`${MAIL_SINK_URL}/api/v1/message/${found.ID}`);

      return (await res.json()) as MailpitMessage;
    }

    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  throw new Error(
    `No mail to ${to} with a subject matching ${subject} (got: ${(await findMails(to)).map((m) => m.Subject).join(' | ')})`,
  );
};

const replyToOf = (mail: MailpitMessage) => mail.ReplyTo.map((address) => address.Address);

const trpcPost = async (page: Page, teamId: number, route: string, json: unknown) =>
  await page.context().request.post(`${NEXT_PUBLIC_WEBAPP_URL()}/api/trpc/${route}`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json', 'x-team-id': String(teamId) },
    data: JSON.stringify({ json }),
  });

const signIn = async (browser: Browser, email: string, redirectPath = '/') => {
  const page = await browser.newPage({ deviceScaleFactor: SHOTS_DIR ? 2 : 1 });

  await apiSignin({ page, email, redirectPath });

  return page;
};

/** A version-2 draft with one signer who has a signature field, ready to send. */
const seedSendableDraft = async ({
  owner,
  teamId,
  signerEmail,
  title = DOCUMENT_TITLE,
  meta = {},
}: {
  owner: { id: number; email: string; name: string | null };
  teamId: number;
  signerEmail: string;
  title?: string;
  meta?: { subject?: string; message?: string; emailReplyTo?: string };
}) => {
  // seedDraftDocument takes the full Prisma User; only id, email and name are read.
  const draft = await seedDraftDocument(owner as Parameters<typeof seedDraftDocument>[0], teamId, [signerEmail], {
    internalVersion: 2,
    createDocumentOptions: { title },
  });

  await prisma.recipient.updateMany({ where: { envelopeId: draft.id }, data: { name: 'Amit Signer', signedAt: null } });
  await prisma.field.updateMany({
    where: { envelopeId: draft.id },
    data: {
      type: FieldType.SIGNATURE,
      fieldMeta: { type: 'signature' },
      positionX: 10,
      positionY: 10,
      width: 20,
      height: 5,
    },
  });
  await prisma.documentMeta.update({ where: { id: draft.documentMetaId }, data: meta });

  return draft;
};

const setTeamStandard = async (teamId: number, subject: string | null, message: string | null) =>
  await prisma.teamGlobalSettings.updateMany({
    where: { team: { id: teamId } },
    data: { stEmailSubject: subject, stEmailMessage: message },
  });

const distribute = async (page: Page, teamId: number, envelopeId: string, meta?: Record<string, unknown>) => {
  const res = await trpcPost(page, teamId, 'envelope.distribute', { envelopeId, ...(meta ? { meta } : {}) });

  expect(res.ok(), await res.text()).toBe(true);
};

/** The sender of the proof screenshots: the exact sample address when screenshots are saved. */
const seedCarl = async () => {
  const email = SHOTS_DIR ? 'carl.sample@example.com' : unique('carl.sample');

  if (SHOTS_DIR && (await prisma.user.findFirst({ where: { email } }))) {
    await unseedUserByEmail(email);
  }

  return await seedUser({ name: 'Carl Sample', email });
};

const shot = async (page: Page, name: string) => {
  if (!SHOTS_DIR) {
    return;
  }

  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, name) });
};

test('[EMAIL-DEFAULTS]: the signing email carries Reply-To = the sender, and a typed reply-to wins', async ({
  browser,
}) => {
  requireMailSink();
  requireSwitchesOn();

  const { user: owner, team } = await seedUser({ name: 'Carl Sample', email: unique('carl.sample') });
  await prisma.teamGlobalSettings.updateMany({
    where: { team: { id: team.id } },
    data: { emailReplyTo: 'team-inbox@example.com' },
  });

  const page = await signIn(browser, owner.email);

  const plainSigner = unique('amit.signer');
  const plain = await seedSendableDraft({ owner, teamId: team.id, signerEmail: plainSigner });
  await distribute(page, team.id, plain.id);

  const plainMail = await waitForMail(plainSigner);
  expect(replyToOf(plainMail)).toEqual([owner.email]);
  // No standard set: the built-in subject names the document.
  expect(plainMail.Subject).toBe(`Please sign: ${DOCUMENT_TITLE}`);

  const typedSigner = unique('amit.signer');
  const typed = await seedSendableDraft({ owner, teamId: team.id, signerEmail: typedSigner });
  await distribute(page, team.id, typed.id, { emailReplyTo: 'deal-desk@example.com' });

  expect(replyToOf(await waitForMail(typedSigner))).toEqual(['deal-desk@example.com']);

  // An API-created document: the team setting is not copied into its meta as if it were typed,
  // and the token's user is the sender.
  const { token } = await createApiToken({
    userId: owner.id,
    teamId: team.id,
    tokenName: 'email-defaults',
    expiresIn: null,
  });
  const apiSigner = unique('amit.signer');
  const formData = new FormData();
  formData.append('payload', JSON.stringify({ type: 'DOCUMENT', title: 'API NDA' }));
  formData.append('files', new File([examplePdfBuffer], 'example.pdf', { type: 'application/pdf' }));

  const created = (await (
    await fetch(`${V2_API_BASE_URL}/envelope/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })
  ).json()) as { id: string };

  const apiEnvelope = await prisma.envelope.findUniqueOrThrow({
    where: { id: created.id },
    include: { documentMeta: true, envelopeItems: true },
  });
  expect(apiEnvelope.documentMeta.emailReplyTo).toBeNull();

  const apiRecipient = await prisma.recipient.create({
    data: { envelopeId: created.id, email: apiSigner, name: 'Amit Signer', token: nanoid() },
  });
  await prisma.field.create({
    data: {
      envelopeId: created.id,
      envelopeItemId: apiEnvelope.envelopeItems[0].id,
      recipientId: apiRecipient.id,
      type: FieldType.SIGNATURE,
      fieldMeta: { type: 'signature' },
      page: 1,
      positionX: 10,
      positionY: 10,
      width: 20,
      height: 5,
      customText: '',
      inserted: false,
    },
  });

  const distributed = await fetch(`${V2_API_BASE_URL}/envelope/distribute`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ envelopeId: created.id }),
  });
  expect(distributed.ok, await distributed.text()).toBe(true);
  expect(replyToOf(await waitForMail(apiSigner))).toEqual([owner.email]);

  await page.close();
});

test("[EMAIL-DEFAULTS]: another member's document carries that member's address, also when the admin sends it", async ({
  browser,
}) => {
  requireMailSink();
  requireSwitchesOn();

  const { user: admin, team } = await seedUser({ name: 'Team Admin', email: unique('admin') });
  const member = await seedTeamMember({ teamId: team.id, name: 'Mia Member', role: TeamMemberRole.MEMBER });

  const memberPage = await signIn(browser, member.email);
  const memberSigner = unique('amit.signer');
  const memberDraft = await seedSendableDraft({ owner: member, teamId: team.id, signerEmail: memberSigner });
  await distribute(memberPage, team.id, memberDraft.id);

  expect(replyToOf(await waitForMail(memberSigner))).toEqual([member.email]);

  // The admin presses Send on the member's document: the owner (the member) stays "the sender".
  const adminPage = await signIn(browser, admin.email);
  const adminSentSigner = unique('amit.signer');
  const adminSent = await seedSendableDraft({ owner: member, teamId: team.id, signerEmail: adminSentSigner });
  await distribute(adminPage, team.id, adminSent.id);

  expect(replyToOf(await waitForMail(adminSentSigner))).toEqual([member.email]);

  // An owner who is no longer in the team is never used: the team setting (or nothing) applies.
  const leaverSigner = unique('amit.signer');
  const outsider = await seedUser({ name: 'Former Member', email: unique('former') });
  const leaverDraft = await seedSendableDraft({ owner: outsider.user, teamId: team.id, signerEmail: leaverSigner });
  await distribute(adminPage, team.id, leaverDraft.id);

  const leaverMail = await waitForMail(leaverSigner);
  expect(replyToOf(leaverMail)).not.toContain(outsider.user.email);
  expect(replyToOf(leaverMail)).toEqual([]);

  await memberPage.close();
  await adminPage.close();
});

test('[EMAIL-DEFAULTS]: the team standard arrives rendered, the document subject wins, clearing it brings back the built-in subject', async ({
  browser,
}) => {
  requireMailSink();
  requireSwitchesOn();

  const isProof = Boolean(SHOTS_DIR);
  const { user: owner, team } = await seedCarl();
  await prisma.team.update({ where: { id: team.id }, data: { name: 'Solid Ten' } });

  const page = await signIn(browser, owner.email, `/t/${team.url}/settings/email`);

  // The admin saves the standard on the settings page.
  await page.getByTestId('st-email-subject-input').fill(SAMPLE_SUBJECT);
  await page.getByTestId('st-email-message-input').fill(SAMPLE_MESSAGE);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Email preferences updated').first()).toBeVisible();

  const saved = await prisma.teamGlobalSettings.findFirstOrThrow({ where: { team: { id: team.id } } });
  expect(saved.stEmailSubject).toBe(SAMPLE_SUBJECT);
  expect(saved.stEmailMessage).toBe(SAMPLE_MESSAGE);

  await page.reload();
  await expect(page.getByTestId('st-email-subject-input')).toHaveValue(SAMPLE_SUBJECT);
  await page.getByTestId('st-email-subject-input').scrollIntoViewIfNeeded();
  await shot(page, 'settings-standard-subject-message.png');

  const signer = isProof ? 'amit.signer@example.com' : unique('amit.signer');
  const draft = await seedSendableDraft({ owner, teamId: team.id, signerEmail: signer });
  await distribute(page, team.id, draft.id);

  const mail = await waitForMail(signer, /^Signature requested: /);
  expect(mail.Subject).toBe(`Signature requested: ${DOCUMENT_TITLE}`);
  expect(mail.Text).toContain('Hello Amit Signer,');
  expect(mail.Text).toContain(`Carl Sample at Solid Ten sent you "${DOCUMENT_TITLE}" to review and sign.`);
  expect(mail.HTML).not.toContain('{sender.name}');
  expect(replyToOf(mail)).toEqual([owner.email]);

  if (SHOTS_DIR) {
    const headers = (await (await fetch(`${MAIL_SINK_URL}/api/v1/message/${mail.ID}/headers`)).json()) as Record<
      string,
      string[]
    >;
    fs.writeFileSync(
      path.join(SHOTS_DIR, 'received-email-headers.txt'),
      `${['From', 'Reply-To', 'Subject'].map((name) => `${name}: ${(headers[name] ?? []).join(', ')}`).join('\n')}\n`,
    );

    const mailPage = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 760, height: 900 } });
    await mailPage.setContent(mail.HTML, { waitUntil: 'load' });
    await mailPage.screenshot({ path: path.join(SHOTS_DIR, 'received-email.png'), fullPage: true });
    await mailPage.close();
  }

  // The document's own subject wins over the standard.
  const ownSigner = unique('amit.signer');
  const own = await seedSendableDraft({
    owner,
    teamId: team.id,
    signerEmail: ownSigner,
    meta: { subject: 'Own subject for {signer.name}' },
  });
  await distribute(page, team.id, own.id);
  expect((await waitForMail(ownSigner)).Subject).toBe('Own subject for Amit Signer');

  // Cleared standard: the built-in subject with the document title comes back.
  await setTeamStandard(team.id, null, null);
  const clearedSigner = unique('amit.signer');
  const cleared = await seedSendableDraft({ owner, teamId: team.id, signerEmail: clearedSigner, title: 'Cleared NDA' });
  await distribute(page, team.id, cleared.id);
  const clearedMail = await waitForMail(clearedSigner);
  expect(clearedMail.Subject).toBe('Please sign: Cleared NDA');
  expect(clearedMail.Text).not.toContain('review and sign');

  await page.close();
});

test('[EMAIL-DEFAULTS]: a reminder (resend) uses the same subject rule', async ({ browser }) => {
  requireMailSink();
  requireSwitchesOn();

  const { user: owner, team } = await seedUser({ name: 'Carl Sample', email: unique('carl.sample') });
  await setTeamStandard(team.id, SAMPLE_SUBJECT, SAMPLE_MESSAGE);

  const page = await signIn(browser, owner.email);
  const signer = unique('amit.signer');
  const draft = await seedSendableDraft({ owner, teamId: team.id, signerEmail: signer, title: 'Reminder NDA' });
  await distribute(page, team.id, draft.id);
  await waitForMail(signer, /^Signature requested: Reminder NDA$/);

  const recipient = await prisma.recipient.findFirstOrThrow({ where: { envelopeId: draft.id } });
  const res = await trpcPost(page, team.id, 'envelope.redistribute', {
    envelopeId: draft.id,
    recipients: [recipient.id],
  });
  expect(res.ok(), await res.text()).toBe(true);

  const reminder = await waitForMail(signer, /^Reminder: /);
  expect(reminder.Subject).toBe('Reminder: Signature requested: Reminder NDA');
  expect(reminder.Text).toContain('Hello Amit Signer,');
  expect(replyToOf(reminder)).toEqual([owner.email]);

  await page.close();
});

test("[EMAIL-DEFAULTS]: team A's standard never appears in team B's mail", async ({ browser }) => {
  requireMailSink();
  requireSwitchesOn();

  const teamA = await seedUser({ name: 'Alice A', email: unique('alice') });
  const teamB = await seedUser({ name: 'Bob B', email: unique('bob') });
  await setTeamStandard(teamA.team.id, 'TEAM-A-ONLY {document.name}', 'TEAM-A-MESSAGE');

  const pageB = await signIn(browser, teamB.user.email);
  const signer = unique('amit.signer');
  const draft = await seedSendableDraft({
    owner: teamB.user,
    teamId: teamB.team.id,
    signerEmail: signer,
    title: 'B deal',
  });
  await distribute(pageB, teamB.team.id, draft.id);

  const mail = await waitForMail(signer);
  expect(mail.Subject).toBe('Please sign: B deal');
  expect(mail.HTML).not.toContain('TEAM-A');
  expect(mail.Text).not.toContain('TEAM-A');
  expect(replyToOf(mail)).toEqual([teamB.user.email]);

  // Team B cannot read team A's standard through the Send dialog query either.
  const draftA = await seedSendableDraft({ owner: teamA.user, teamId: teamA.team.id, signerEmail: unique('x') });
  const crossTeam = await pageB
    .context()
    .request.get(
      `${NEXT_PUBLIC_WEBAPP_URL()}/api/trpc/envelope.editor.getStEmailDefaults?input=${encodeURIComponent(
        JSON.stringify({ json: { envelopeId: draftA.id } }),
      )}`,
      { headers: { ...WEBAPP_ORIGIN_HEADERS, 'x-team-id': String(teamB.team.id) } },
    );
  expect(crossTeam.ok()).toBe(false);
  expect(await crossTeam.text()).not.toContain('TEAM-A');

  await pageB.close();
});

test('[EMAIL-DEFAULTS]: a member without the settings role cannot change the standard', async ({ browser }) => {
  requireSwitchesOn();

  const { team } = await seedUser({ name: 'Team Admin', email: unique('admin') });
  await setTeamStandard(team.id, 'Admin subject', null);
  const member = await seedTeamMember({ teamId: team.id, name: 'Mia Member', role: TeamMemberRole.MEMBER });

  const page = await signIn(browser, member.email);
  const res = await trpcPost(page, team.id, 'team.settings.update', {
    teamId: team.id,
    data: { stEmailSubject: 'Hijacked {signer.name}' },
  });
  expect(res.ok()).toBe(false);

  const settings = await prisma.teamGlobalSettings.findFirstOrThrow({ where: { team: { id: team.id } } });
  expect(settings.stEmailSubject).toBe('Admin subject');

  await page.close();
});

test('[EMAIL-DEFAULTS]: the settings route refuses a subject with a line break', async ({ browser }) => {
  requireSwitchesOn();

  const { user, team } = await seedUser({ name: 'Team Admin', email: unique('admin') });
  const page = await signIn(browser, user.email);

  const res = await trpcPost(page, team.id, 'team.settings.update', {
    teamId: team.id,
    data: { stEmailSubject: 'Hello\r\nBcc: victim@example.com' },
  });
  expect(res.ok()).toBe(false);

  const settings = await prisma.teamGlobalSettings.findFirstOrThrow({ where: { team: { id: team.id } } });
  expect(settings.stEmailSubject).toBeNull();

  await page.close();
});

test('[EMAIL-DEFAULTS]: the Send dialog shows the defaults and stores only what the user changed', async ({
  browser,
}) => {
  requireMailSink();
  requireSwitchesOn();

  const { user: owner, team } = await seedCarl();
  await prisma.team.update({ where: { id: team.id }, data: { name: 'Solid Ten' } });
  await setTeamStandard(team.id, SAMPLE_SUBJECT, SAMPLE_MESSAGE);

  const signer = unique('amit.signer');
  const draft = await seedSendableDraft({ owner, teamId: team.id, signerEmail: signer });

  const page = await signIn(browser, owner.email, `/t/${team.url}/documents/${draft.id}/edit?step=uploadAndRecipients`);
  await page.locator('button[title="Send Envelope"]').click();
  await expect(page.getByRole('heading', { name: 'Send Document' })).toBeVisible();

  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('input[name="meta.emailReplyTo"]')).toHaveValue(owner.email);
  await expect(dialog.locator('input[name="meta.subject"]')).toHaveValue(SAMPLE_SUBJECT);
  await expect(dialog.locator('textarea[name="meta.message"]')).toHaveValue(SAMPLE_MESSAGE);
  await shot(page, 'send-dialog-prefilled.png');

  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Envelope distributed').first()).toBeVisible();

  // Nothing was stored as "typed on the document": a later change of the standard still applies.
  const meta = await prisma.documentMeta.findUniqueOrThrow({ where: { id: draft.documentMetaId } });
  expect(meta.subject).toBeNull();
  expect(meta.message).toBeNull();
  expect(meta.emailReplyTo).toBeNull();

  const mail = await waitForMail(signer);
  expect(mail.Subject).toBe(`Signature requested: ${DOCUMENT_TITLE}`);
  expect(replyToOf(mail)).toEqual([owner.email]);

  // A changed field is stored.
  const changedSigner = unique('amit.signer');
  const changed = await seedSendableDraft({ owner, teamId: team.id, signerEmail: changedSigner, title: 'Changed NDA' });
  await page.goto(`/t/${team.url}/documents/${changed.id}/edit?step=uploadAndRecipients`);
  await page.locator('button[title="Send Envelope"]').click();
  const changedDialog = page.getByRole('dialog');
  await expect(changedDialog.locator('input[name="meta.subject"]')).toHaveValue(SAMPLE_SUBJECT);
  await changedDialog.locator('input[name="meta.subject"]').fill('Please countersign {document.name}');
  await changedDialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Envelope distributed').first()).toBeVisible();

  const changedMeta = await prisma.documentMeta.findUniqueOrThrow({ where: { id: changed.documentMetaId } });
  expect(changedMeta.subject).toBe('Please countersign {document.name}');
  expect(changedMeta.emailReplyTo).toBeNull();
  expect((await waitForMail(changedSigner)).Subject).toBe('Please countersign Changed NDA');

  await page.close();
});

test('[EMAIL-DEFAULTS]: with no standard the Send dialog shows the built-in text as placeholder', async ({
  browser,
}) => {
  requireSwitchesOn();

  const { user: owner, team } = await seedCarl();
  await prisma.team.update({ where: { id: team.id }, data: { name: 'Solid Ten' } });
  const draft = await seedSendableDraft({ owner, teamId: team.id, signerEmail: unique('amit.signer') });

  const page = await signIn(browser, owner.email, `/t/${team.url}/documents/${draft.id}/edit?step=uploadAndRecipients`);
  await page.locator('button[title="Send Envelope"]').click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('input[name="meta.emailReplyTo"]')).toHaveValue(owner.email);
  await expect(dialog.locator('input[name="meta.subject"]')).toHaveValue('');
  await expect(dialog.locator('input[name="meta.subject"]')).toHaveAttribute(
    'placeholder',
    `Please sign: ${DOCUMENT_TITLE}`,
  );
  await expect(dialog.locator('textarea[name="meta.message"]')).toHaveValue('');
  await expect(dialog.locator('textarea[name="meta.message"]')).toHaveAttribute(
    'placeholder',
    /has invited you to sign/,
  );
  await shot(page, 'send-dialog-no-standard.png');

  await page.close();
});

test('[EMAIL-DEFAULTS]: switches off: Reply-To and subject behave as before', async ({ browser }) => {
  requireMailSink();
  requireSwitchesOff();

  const { user: owner, team } = await seedUser({ name: 'Carl Sample', email: unique('carl.sample') });
  const page = await signIn(browser, owner.email);

  const noSettingSigner = unique('amit.signer');
  const noSetting = await seedSendableDraft({ owner, teamId: team.id, signerEmail: noSettingSigner, title: 'Old NDA' });
  await distribute(page, team.id, noSetting.id);

  const noSettingMail = await waitForMail(noSettingSigner);
  expect(replyToOf(noSettingMail)).toEqual([]);
  expect(noSettingMail.Subject).toBe(`${team.name} invited you to sign a document`);

  await prisma.teamGlobalSettings.updateMany({
    where: { team: { id: team.id } },
    data: { emailReplyTo: 'team-inbox@example.com' },
  });

  const settingSigner = unique('amit.signer');
  const withSetting = await seedSendableDraft({ owner, teamId: team.id, signerEmail: settingSigner });
  await distribute(page, team.id, withSetting.id);

  expect(replyToOf(await waitForMail(settingSigner))).toEqual(['team-inbox@example.com']);

  await page.close();
});
