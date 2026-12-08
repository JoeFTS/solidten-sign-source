import fs from 'node:fs';
import path from 'node:path';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { mapDocumentIdToSecondaryId, mapSecondaryIdToTemplateId } from '@documenso/lib/utils/envelope';
import { prisma } from '@documenso/prisma';
import { DocumentStatus, EnvelopeType, RecipientRole } from '@documenso/prisma/client';
import { seedUser } from '@documenso/prisma/seed/users';
import type {
  TCreateEnvelopePayload,
  TCreateEnvelopeResponse,
} from '@documenso/trpc/server/envelope-router/create-envelope.types';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, request as playwrightRequest, test } from '@playwright/test';

import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

/**
 * Solid Ten Sign: "Confidential: email a download link only, no attached PDF" (12/8).
 *
 * Reads the mail sink (Mailpit), so it needs E2E_MAIL_SINK_URL. With E2E_LINK_ONLY_SHOTS=<folder>
 * the tests also save the screenshots there.
 */

test.describe.configure({ mode: 'serial', timeout: 240_000 });
test.use({ deviceScaleFactor: 2 });

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();
const API_URL = `${WEBAPP_BASE_URL}/api/v2-beta`;
const MAIL_SINK_URL = process.env.E2E_MAIL_SINK_URL;
const SHOTS_DIR = process.env.E2E_LINK_ONLY_SHOTS;
const COMPLETED_SUBJECT = 'Signing Complete!';
const CONFIDENTIAL_TEXT = 'This document is confidential, so it is not attached to this email.';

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
  const { token } = await createApiToken({ userId: user.id, teamId: team.id, tokenName: 'link-only', expiresIn: null });

  return { user, team, organisation, authHeaders: { Authorization: `Bearer ${token}` } };
};

type Owner = Awaited<ReturnType<typeof createOwner>>;

const createEnvelope = async (
  request: APIRequestContext,
  owner: Owner,
  {
    meta,
    signerEmail,
    ccEmail,
    type = EnvelopeType.DOCUMENT,
  }: { meta: Record<string, unknown>; signerEmail: string; ccEmail: string; type?: EnvelopeType },
) => {
  const payload = {
    type,
    title: 'Confidential Settlement Agreement',
    meta: { distributionMethod: 'EMAIL', ...meta },
    recipients: [
      {
        email: signerEmail,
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
      { email: ccEmail, name: 'Casey Copy', role: RecipientRole.CC },
    ],
  } as TCreateEnvelopePayload;

  const formData = new FormData();
  formData.append('payload', JSON.stringify(payload));
  formData.append('files', new File([examplePdf], 'settlement.pdf', { type: 'application/pdf' }));

  return await request.post(`${API_URL}/envelope/create`, { headers: owner.authHeaders, multipart: formData });
};

const createEnvelopeOk = async (...args: Parameters<typeof createEnvelope>) => {
  const res = await createEnvelope(...args);
  expect(res.ok(), await res.text()).toBeTruthy();

  return ((await res.json()) as TCreateEnvelopeResponse).id;
};

const storedLinkOnly = async (envelopeId: string) => {
  const { documentMeta } = await prisma.envelope.findUniqueOrThrow({
    where: { id: envelopeId },
    select: { documentMeta: true },
  });

  return (documentMeta?.emailSettings as { completedCopyLinkOnly?: boolean } | null)?.completedCopyLinkOnly;
};

const trpcPost = async (request: APIRequestContext, route: string, json: Record<string, unknown>) =>
  await request.post(`${WEBAPP_BASE_URL}/api/trpc/${route}`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json' },
    data: JSON.stringify({ json }),
  });

type MailSummary = { ID: string; Subject: string; Attachments: number };

const findMails = async (to: string) => {
  const res = await fetch(`${MAIL_SINK_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  const body = (await res.json()) as { messages?: MailSummary[] };

  return body.messages ?? [];
};

const waitForCompletedMail = async (to: string, timeoutMs = 90_000) => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const found = (await findMails(to)).find((mail) => mail.Subject === COMPLETED_SUBJECT);

    if (found) {
      const res = await fetch(`${MAIL_SINK_URL}/api/v1/message/${found.ID}`);
      const message = (await res.json()) as { Text: string; HTML: string };

      return { ...found, text: message.Text, html: message.HTML };
    }

    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  throw new Error(`No "${COMPLETED_SUBJECT}" mail to ${to}`);
};

const completionDeliveries = async (envelopeId: string) =>
  Object.fromEntries(
    (
      await prisma.documentAuditLog.findMany({
        where: {
          envelopeId,
          type: 'EMAIL_SENT',
          data: { path: ['emailType'], equals: 'DOCUMENT_COMPLETED' },
        },
      })
    ).map((log) => {
      const data = log.data as { recipientEmail: string; documentDelivery?: string };

      return [data.recipientEmail, data.documentDelivery];
    }),
  );

/**
 * Sends the envelope, signs it as the one signer, and waits for it to be sealed. The signing runs in
 * a browser of its own: on a confidential document it grants that browser the signed copy.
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
    include: { recipients: { include: { fields: true } } },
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

  return { signer, cc };
};

test.describe('Solid Ten Sign: confidential documents are emailed as a download link only', () => {
  test('with the option on, no completion email carries the PDF; the signer link asks for the emailed code', async ({
    request,
    page,
  }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const signerEmail = uniqueEmail('signer');
    const ccEmail = uniqueEmail('cc');

    const envelopeId = await createEnvelopeOk(request, owner, {
      meta: { emailSettings: { completedCopyLinkOnly: true } },
      signerEmail,
      ccEmail,
    });
    expect(await storedLinkOnly(envelopeId)).toBe(true);

    const { signer, cc } = await sendAndComplete(request, owner, envelopeId);

    const signerMail = await waitForCompletedMail(signerEmail);
    const ccMail = await waitForCompletedMail(ccEmail);
    const ownerMail = await waitForCompletedMail(owner.user.email);

    for (const mail of [signerMail, ccMail, ownerMail]) {
      expect(mail.Attachments).toBe(0);
      expect(mail.text).toContain(CONFIDENTIAL_TEXT);
      expect(mail.text).not.toContain('too large');
    }

    expect(signerMail.text).toContain(`/sign/${signer.token}/complete`);
    expect(ccMail.text).toContain(`/sign/${cc.token}/complete`);
    expect(ownerMail.text).toContain(`/t/${owner.team.url}/documents/${envelopeId}`);

    expect(await completionDeliveries(envelopeId)).toEqual({
      [signerEmail]: 'LINK',
      [ccEmail]: 'LINK',
      [owner.user.email]: 'LINK',
    });

    // The emailed link is the signer's page. Since conf-access it first asks for an emailed code, and
    // the file is not served without it (conf-access.spec.ts downloads the sealed PDF after the code).
    await page.goto(`/sign/${signer.token}/complete`);
    await expect(page).toHaveURL(new RegExp(`/sign/${signer.token}/access$`));
    await expect(page.getByRole('heading', { name: 'This document is confidential' })).toBeVisible();

    const [item] = await prisma.envelopeItem.findMany({ where: { envelopeId } });
    const pdfRes = await request.get(
      `${WEBAPP_BASE_URL}/api/files/token/${signer.token}/envelope/${envelopeId}/envelopeItem/${item.id}/dataId/${item.documentDataId}/current/item.pdf`,
    );
    expect(pdfRes.status()).toBe(403);

    // A resend of the signed copy (offered when the first one was not delivered) is a link as well.
    await prisma.recipient.update({ where: { id: signer.id }, data: { deliveryFailedAt: new Date() } });

    const resendRes = await request.post(`${API_URL}/envelope/recipient/resend-signed-copy`, {
      headers: owner.authHeaders,
      data: { envelopeId, recipientId: signer.id },
    });
    expect(resendRes.ok(), await resendRes.text()).toBeTruthy();

    await expect
      .poll(async () => (await findMails(signerEmail)).filter((mail) => mail.Subject === COMPLETED_SUBJECT).length, {
        timeout: 90_000,
      })
      .toBe(2);
    expect(
      (await findMails(signerEmail))
        .filter((mail) => mail.Subject === COMPLETED_SUBJECT)
        .map((mail) => mail.Attachments),
    ).toEqual([0, 0]);

    const resendAudit = await prisma.documentAuditLog.findFirstOrThrow({
      where: { envelopeId, type: 'EMAIL_SENT', data: { path: ['isResending'], equals: true } },
    });
    expect(resendAudit.data).toMatchObject({ recipientEmail: signerEmail, documentDelivery: 'LINK' });

    await page.goto(`${MAIL_SINK_URL}/view/${signerMail.ID}`);
    await expect(page.frameLocator('iframe').first().getByText(CONFIDENTIAL_TEXT)).toBeVisible();
    await shot(page, '03-mailpit-completed-email-link-only.png');
  });

  test('with the option off, every completion email attaches the PDF', async ({ request, page }) => {
    test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

    const owner = await createOwner();
    const signerEmail = uniqueEmail('signer');
    const ccEmail = uniqueEmail('cc');

    const envelopeId = await createEnvelopeOk(request, owner, { meta: {}, signerEmail, ccEmail });
    expect(await storedLinkOnly(envelopeId)).toBeUndefined();

    await sendAndComplete(request, owner, envelopeId);

    const signerMail = await waitForCompletedMail(signerEmail);
    const ccMail = await waitForCompletedMail(ccEmail);
    const ownerMail = await waitForCompletedMail(owner.user.email);

    for (const mail of [signerMail, ccMail, ownerMail]) {
      expect(mail.Attachments).toBe(1);
      expect(mail.text).not.toContain(CONFIDENTIAL_TEXT);
    }

    expect(await completionDeliveries(envelopeId)).toEqual({
      [signerEmail]: 'ATTACHMENT',
      [ccEmail]: 'ATTACHMENT',
      [owner.user.email]: 'ATTACHMENT',
    });

    await page.goto(`${MAIL_SINK_URL}/view/${signerMail.ID}`);
    await expect(page.frameLocator('iframe').first().getByText('Continue by downloading the document.')).toBeVisible();
    await shot(page, '04-mailpit-completed-email-with-attachment.png');
  });

  test('the team default applies to new documents and to API calls that leave the option out', async ({
    request,
    page,
  }) => {
    const owner = await createOwner();

    await apiSignin({ page, email: owner.user.email, redirectPath: `/t/${owner.team.url}/settings/email` });

    await page
      .getByTestId('inheritable-email-document-settings')
      .getByRole('combobox')
      .filter({ hasText: 'Inherit from organization' })
      .click();
    await page.getByRole('option', { name: 'Override organization settings' }).click();
    await page.getByRole('checkbox', { name: /Confidential: email a download link only/ }).check();
    await shot(page, '02-team-default-setting.png');
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await expect(page.getByText('Your email preferences have been updated').first()).toBeVisible();

    const teamSettings = await prisma.teamGlobalSettings.findFirstOrThrow({ where: { team: { id: owner.team.id } } });
    expect((teamSettings.emailDocumentSettings as { completedCopyLinkOnly?: boolean }).completedCopyLinkOnly).toBe(
      true,
    );

    const recipients = { signerEmail: uniqueEmail('signer'), ccEmail: uniqueEmail('cc') };

    const plain = await createEnvelopeOk(request, owner, { meta: {}, ...recipients });
    const partial = await createEnvelopeOk(request, owner, {
      meta: { emailSettings: { recipientSigned: false } },
      ...recipients,
    });
    const overridden = await createEnvelopeOk(request, owner, {
      meta: { emailSettings: { completedCopyLinkOnly: false } },
      ...recipients,
    });

    expect(await storedLinkOnly(plain)).toBe(true);
    expect(await storedLinkOnly(partial)).toBe(true);
    expect(await storedLinkOnly(overridden)).toBe(false);

    // An update that sends other email settings keeps the confidential choice.
    const updateRes = await request.post(`${API_URL}/envelope/update`, {
      headers: owner.authHeaders,
      data: { envelopeId: plain, meta: { emailSettings: { documentPending: false } } },
    });
    expect(updateRes.ok(), await updateRes.text()).toBeTruthy();
    expect(await storedLinkOnly(plain)).toBe(true);

    const invalidRes = await createEnvelope(request, owner, {
      meta: { emailSettings: { completedCopyLinkOnly: 'yes' } },
      ...recipients,
    });
    expect(invalidRes.status()).toBe(400);

    // The API adapter turns the string "false" into true for plain booleans; this key refuses it.
    const stringFalseRes = await createEnvelope(request, owner, {
      meta: { emailSettings: { completedCopyLinkOnly: 'false' } },
      ...recipients,
    });
    expect(stringFalseRes.status()).toBe(400);
  });

  test('a team that inherits takes the organisation default', async ({ request }) => {
    const owner = await createOwner();

    await prisma.organisationGlobalSettings.updateMany({
      where: { organisation: { id: owner.organisation.id } },
      data: { emailDocumentSettings: { documentCompleted: true, completedCopyLinkOnly: true } },
    });

    const envelopeId = await createEnvelopeOk(request, owner, {
      meta: {},
      signerEmail: uniqueEmail('signer'),
      ccEmail: uniqueEmail('cc'),
    });

    expect(await storedLinkOnly(envelopeId)).toBe(true);
  });

  test('the option is set in the document settings of the editor', async ({ request, page }) => {
    const owner = await createOwner();
    const envelopeId = await createEnvelopeOk(request, owner, {
      meta: {},
      signerEmail: uniqueEmail('signer'),
      ccEmail: uniqueEmail('cc'),
    });

    await apiSignin({
      page,
      email: owner.user.email,
      redirectPath: `/t/${owner.team.url}/documents/${envelopeId}/edit`,
    });

    await page.locator('button[title="Settings"]').click();
    await expect(page.getByRole('heading', { name: 'Document Settings' })).toBeVisible();
    await page.getByRole('button', { name: 'Notifications' }).click();

    const checkbox = page.getByRole('checkbox', { name: /Confidential: email a download link only/ });
    await expect(checkbox).toHaveAttribute('aria-checked', 'false');
    await checkbox.click();
    await expect(page.getByText('Signers get a link to download the signed document')).toBeVisible();
    await page.getByTestId('email-link-only').scrollIntoViewIfNeeded();
    if (SHOTS_DIR) {
      await page.getByRole('dialog').screenshot({ path: path.join(SHOTS_DIR, '01-document-settings-option.png') });
    }

    await page.getByRole('button', { name: 'Update' }).click();
    await expect.poll(async () => await storedLinkOnly(envelopeId)).toBe(true);
  });

  test('a document made from a template keeps the template choice; the request override wins', async ({ request }) => {
    const owner = await createOwner();
    const recipients = { signerEmail: uniqueEmail('signer'), ccEmail: uniqueEmail('cc') };

    const useTemplate = async (templateId: string, override?: Record<string, unknown>) => {
      const formData = new FormData();
      formData.append('payload', JSON.stringify({ envelopeId: templateId, ...(override ? { override } : {}) }));

      const res = await request.post(`${API_URL}/envelope/use`, { headers: owner.authHeaders, multipart: formData });
      expect(res.ok(), await res.text()).toBeTruthy();

      return ((await res.json()) as { id: string }).id;
    };

    const confidentialTemplate = await createEnvelopeOk(request, owner, {
      meta: { emailSettings: { completedCopyLinkOnly: true } },
      type: EnvelopeType.TEMPLATE,
      ...recipients,
    });
    const plainTemplate = await createEnvelopeOk(request, owner, {
      meta: {},
      type: EnvelopeType.TEMPLATE,
      ...recipients,
    });

    expect(await storedLinkOnly(await useTemplate(confidentialTemplate))).toBe(true);
    expect(
      await storedLinkOnly(await useTemplate(confidentialTemplate, { emailSettings: { documentPending: false } })),
    ).toBe(true);
    expect(
      await storedLinkOnly(
        await useTemplate(confidentialTemplate, { emailSettings: { completedCopyLinkOnly: false } }),
      ),
    ).toBe(false);

    // A template made before the team turned the default on takes the team default.
    await prisma.teamGlobalSettings.updateMany({
      where: { team: { id: owner.team.id } },
      data: { emailDocumentSettings: { completedCopyLinkOnly: true } },
    });
    expect(await storedLinkOnly(await useTemplate(plainTemplate))).toBe(true);
  });

  test('API v1 keeps an explicit choice under a team default and refuses a value that is not true or false', async ({
    request,
  }) => {
    const owner = await createOwner();
    const recipients = { signerEmail: uniqueEmail('signer'), ccEmail: uniqueEmail('cc') };

    // A template without its own choice, made before the team turns the default on.
    const templateId = await createEnvelopeOk(request, owner, { meta: {}, type: EnvelopeType.TEMPLATE, ...recipients });
    const template = await prisma.envelope.findUniqueOrThrow({
      where: { id: templateId },
      include: { recipients: { orderBy: { id: 'asc' } } },
    });
    const v1TemplateId = mapSecondaryIdToTemplateId(template.secondaryId);
    const v1Headers = { Authorization: owner.authHeaders.Authorization, 'Content-Type': 'application/json' };

    const createDocument = async (emailSettings?: unknown) =>
      await request.post(`${WEBAPP_BASE_URL}/api/v1/templates/${v1TemplateId}/create-document`, {
        headers: v1Headers,
        data: {
          title: 'From template',
          recipients: template.recipients.map((recipient) => ({ name: recipient.name, email: recipient.email })),
          ...(emailSettings === undefined ? {} : { meta: { emailSettings } }),
        },
      });

    const generateDocument = async (emailSettings?: unknown) =>
      await request.post(`${WEBAPP_BASE_URL}/api/v1/templates/${v1TemplateId}/generate-document`, {
        headers: v1Headers,
        data: {
          title: 'From template',
          recipients: template.recipients.map((recipient) => ({ id: recipient.id, email: recipient.email })),
          ...(emailSettings === undefined ? {} : { meta: { emailSettings } }),
        },
      });

    const storedFor = async (res: Awaited<ReturnType<typeof createDocument>>) => {
      expect(res.ok(), await res.text()).toBeTruthy();
      const { documentId } = (await res.json()) as { documentId: number };
      const envelope = await prisma.envelope.findFirstOrThrow({
        where: { secondaryId: mapDocumentIdToSecondaryId(documentId), type: EnvelopeType.DOCUMENT },
      });

      return { linkOnly: await storedLinkOnly(envelope.id), envelopeId: envelope.id };
    };

    // Team default off: an explicit true is kept.
    expect((await storedFor(await createDocument({ completedCopyLinkOnly: true }))).linkOnly).toBe(true);

    await prisma.teamGlobalSettings.updateMany({
      where: { team: { id: owner.team.id } },
      data: { emailDocumentSettings: { completedCopyLinkOnly: true } },
    });

    // Team default on: an explicit false is kept; leaving it out takes the default.
    const explicitFalse = await storedFor(await createDocument({ completedCopyLinkOnly: false }));
    expect(explicitFalse.linkOnly).toBe(false);
    expect((await storedFor(await createDocument())).linkOnly).toBe(true);
    expect((await storedFor(await generateDocument({ completedCopyLinkOnly: false }))).linkOnly).toBe(false);

    // The other email settings stay as creation made them (create-document reads only this key).
    const { documentMeta } = await prisma.envelope.findUniqueOrThrow({
      where: { id: explicitFalse.envelopeId },
      select: { documentMeta: true },
    });
    expect(documentMeta?.emailSettings).toMatchObject({ documentCompleted: true, recipientSigningRequest: true });

    for (const value of ['yes', 'false', 1, null]) {
      expect((await createDocument({ completedCopyLinkOnly: value })).status(), `create ${String(value)}`).toBe(400);
      expect((await generateDocument({ completedCopyLinkOnly: value })).status(), `generate ${String(value)}`).toBe(
        400,
      );
    }

    // A bad value in another key keeps upstream's behaviour on generate-document: accepted, reset to defaults.
    expect(
      (await storedFor(await generateDocument({ recipientSigned: 'not a boolean', completedCopyLinkOnly: false })))
        .linkOnly,
    ).toBe(false);
  });
});
