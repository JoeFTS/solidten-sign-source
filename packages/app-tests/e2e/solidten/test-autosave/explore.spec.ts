import { prisma } from '@documenso/prisma';
import { seedBlankDocument } from '@documenso/prisma/seed/documents';
import { seedBlankTemplate } from '@documenso/prisma/seed/templates';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, type Page, test } from '@playwright/test';
import { DocumentSigningOrder, FieldType } from '@prisma/client';

import { apiSignin } from '../../fixtures/authentication';
import { getEnvelopeEditorSettingsTrigger } from '../../fixtures/envelope-editor';
import { expectToastTextToBeVisible } from '../../fixtures/generic';

/**
 * test-autosave exploration (not a regression spec): probes around the autosave merge fix.
 * Helpers copied from autosave-merge.spec.ts.
 *
 * Solid Ten Sign: the editor autosave keeps every change made within its 1 s delay (8e693cade).
 *
 * Before the fix only the last change of a burst was stored (signing order then title: the order was
 * lost and both signers were emailed at once), and a title-only save blanked the editor's copy of the
 * email settings, so saving the settings dialog afterwards turned the confidential option off.
 */

const MAIL_SINK_URL = process.env.E2E_MAIL_SINK_URL;

// Longer than the 1 s autosave delay plus a slow save round trip.
const SETTLE_MS = 3000;

const CONFIDENTIAL = /Confidential: email a download link only/;

type TDraft = {
  envelopeId: string;
  signerEmails: string[];
};

const openDraftInEditor = async (page: Page, kind: 'document' | 'template' = 'document'): Promise<TDraft> => {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const { user, team } = await seedUser({ name: 'Autosave Sender', email: `autosave-owner-${stamp}@example.com` });
  const signerEmails = [`autosave-first-${stamp}@example.com`, `autosave-second-${stamp}@example.com`];

  const draft =
    kind === 'template'
      ? await seedBlankTemplate(user, team.id, {
          createTemplateOptions: { title: 'Autosave Original', userId: user.id, teamId: team.id, internalVersion: 2 },
        })
      : await seedBlankDocument(user, team.id, {
          internalVersion: 2,
          createDocumentOptions: { title: 'Autosave Original' },
        });

  const envelopeItem = await prisma.envelopeItem.findFirstOrThrow({ where: { envelopeId: draft.id } });

  for (const [index, email] of signerEmails.entries()) {
    await prisma.recipient.create({
      data: {
        envelopeId: draft.id,
        email,
        name: `Signer ${index + 1}`,
        token: `autosave-${stamp}-${index}`,
        signingOrder: index + 1,
        fields: {
          create: {
            envelopeId: draft.id,
            envelopeItemId: envelopeItem.id,
            type: FieldType.SIGNATURE,
            page: 1,
            positionX: 10,
            positionY: 20 + index * 20,
            width: 20,
            height: 5,
            customText: '',
            inserted: false,
            fieldMeta: { type: 'signature' },
          },
        },
      },
    });
  }

  const section = kind === 'template' ? 'templates' : 'documents';

  await apiSignin({
    page,
    email: user.email,
    redirectPath: `/t/${team.url}/${section}/${draft.id}/edit?step=uploadAndRecipients`,
  });

  await expect(page.getByTestId('envelope-title-input')).toHaveValue('Autosave Original');
  await expect(page.locator('#signingOrder')).toBeVisible();

  return { envelopeId: draft.id, signerEmails };
};

const typeTitle = async (page: Page, title: string) => {
  await page.getByTestId('envelope-title-input').fill(title);
};

const turnSigningOrderOn = async (page: Page) => {
  await expect(page.locator('#signingOrder')).toHaveAttribute('aria-checked', 'false');
  await page.locator('#signingOrder').click();
};

const openSettings = async (page: Page) => {
  await getEnvelopeEditorSettingsTrigger(page).click();
  await expect(page.getByRole('heading', { name: 'Document Settings' })).toBeVisible();
};

const saveSettings = async (page: Page, isEmbedded = false) => {
  await page.getByRole('button', { name: 'Update' }).click();

  if (!isEmbedded) {
    await expectToastTextToBeVisible(page, 'Envelope updated');
  }

  await expect(page.getByRole('heading', { name: 'Document Settings' })).toBeHidden();
};

const readStored = async (envelopeId: string) => {
  const envelope = await prisma.envelope.findUniqueOrThrow({
    where: { id: envelopeId },
    include: { documentMeta: true },
  });

  const emailSettings = (envelope.documentMeta.emailSettings ?? {}) as Record<string, unknown>;
  const authOptions = (envelope.authOptions ?? {}) as { globalAccessAuth?: string[] };

  return {
    title: envelope.title,
    status: envelope.status,
    signingOrder: envelope.documentMeta.signingOrder,
    linkOnly: emailSettings.completedCopyLinkOnly ?? false,
    documentDeleted: emailSettings.documentDeleted ?? true,
    accessAuth: authOptions.globalAccessAuth ?? [],
  };
};

const countMailsTo = async (email: string) => {
  const response = await fetch(`${MAIL_SINK_URL}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
  const body = (await response.json()) as { messages_count?: number };

  return body.messages_count ?? 0;
};

const sendFromEditor = async (page: Page) => {
  await page.locator('button[title="Send Envelope"]').click();
  await expect(page.getByRole('heading', { name: 'Send Document' })).toBeVisible();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expectToastTextToBeVisible(page, 'Envelope distributed');
};

const expectOnlyFirstSignerEmailed = async ({ signerEmails }: TDraft) => {
  // 90 s: in the dev server a job's first run can fail to load its handler and is retried after 60 s.
  await expect.poll(async () => await countMailsTo(signerEmails[0]), { timeout: 90_000 }).toBeGreaterThan(0);
  // The second signer's request would go out in the same job run as the first one.
  await new Promise((resolve) => setTimeout(resolve, 3000));
  expect(await countMailsTo(signerEmails[1]), 'second signer must wait for the first to sign').toBe(0);
};

const SHOTS = `${process.env.HOME}/SolidTen-sign-tools/test-runs/test-autosave/shots`;

test.describe('explore', () => {
  test.setTimeout(150_000);

  test('typing a title across a slow save response keeps every character', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    await page.route('**/api/trpc/envelope.update**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.continue();
    });

    const input = page.getByTestId('envelope-title-input');
    await input.click();
    await page.keyboard.press('ControlOrMeta+a');
    const wanted = 'Typed Slowly Across Several Saves 123';
    await page.keyboard.type(wanted, { delay: 160 });
    await page.waitForTimeout(6000);

    const inputValue = await input.inputValue();
    const stored = await readStored(draft.envelopeId);
    console.log('TYPING input=', JSON.stringify(inputValue), 'db=', JSON.stringify(stored.title));
    expect.soft(inputValue).toBe(wanted);
    expect.soft(stored.title).toBe(wanted);
  });

  test('typing a title across a normal-speed save keeps every character', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const input = page.getByTestId('envelope-title-input');
    await input.click();
    await page.keyboard.press('ControlOrMeta+a');
    // A pause > 1 s in the middle lets a save go out while typing continues.
    await page.keyboard.type('First half', { delay: 60 });
    await page.waitForTimeout(1050);
    await page.keyboard.type(' and second half of the title', { delay: 60 });
    await page.waitForTimeout(4000);
    const inputValue = await input.inputValue();
    const stored = await readStored(draft.envelopeId);
    console.log('TYPING2 input=', JSON.stringify(inputValue), 'db=', JSON.stringify(stored.title));
    expect.soft(inputValue).toBe('First half and second half of the title');
    expect.soft(stored.title).toBe('First half and second half of the title');
  });

  test('settings dialog save that fails on the server', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    let failNext = true;
    await page.route('**/api/trpc/envelope.update**', async (route) => {
      if (failNext) {
        failNext = false;
        await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"forced"}' });
        return;
      }
      await route.continue();
    });

    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await page.getByRole('checkbox', { name: CONFIDENTIAL }).click();
    await page.getByRole('button', { name: 'Update' }).click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${SHOTS}/settings-save-failed.png` });
    const successToast = await page.getByText('Envelope updated').count();
    const failToast = await page.getByText('Save failed').count();
    const dialogOpen = await page.getByRole('heading', { name: 'Document Settings' }).count();
    const stored = await readStored(draft.envelopeId);
    console.log(
      'SETTINGS-FAIL successToast=',
      successToast,
      'failToast=',
      failToast,
      'dialogOpen=',
      dialogOpen,
      'db linkOnly=',
      stored.linkOnly,
    );

    // Then rename: does the confidential choice ride along with the next save?
    await typeTitle(page, 'After Failed Settings');
    await page.waitForTimeout(SETTLE_MS);
    const after = await readStored(draft.envelopeId);
    console.log('SETTINGS-FAIL after rename db=', JSON.stringify(after));
    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    console.log(
      'SETTINGS-FAIL dialog shows confidential=',
      await page.getByRole('checkbox', { name: CONFIDENTIAL }).getAttribute('aria-checked'),
    );
    expect.soft(after.linkOnly).toBe(true);
  });

  test('signing order turned on and Send clicked at once: order stored, only first signer emailed', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    await turnSigningOrderOn(page);
    await page.locator('button[title="Send Envelope"]').click();
    await expect(page.getByRole('heading', { name: 'Send Document' })).toBeVisible();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');
    const stored = await readStored(draft.envelopeId);
    console.log('ORDER-SEND db=', JSON.stringify(stored));
    expect.soft(stored.signingOrder).toBe(DocumentSigningOrder.SEQUENTIAL);
    await expectOnlyFirstSignerEmailed(draft);
  });

  test('rename and Send at once: email subject carries the new title', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    await typeTitle(page, 'Sent Right Away');
    await page.locator('button[title="Send Envelope"]').click();
    await expect(page.getByRole('heading', { name: 'Send Document' })).toBeVisible();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');
    expect((await readStored(draft.envelopeId)).title).toBe('Sent Right Away');
    await expect.poll(async () => await countMailsTo(draft.signerEmails[0]), { timeout: 90_000 }).toBeGreaterThan(0);
    const r = await fetch(
      `${MAIL_SINK_URL}/api/v1/search?query=${encodeURIComponent(`to:"${draft.signerEmails[0]}"`)}`,
    );
    const subjects = ((await r.json()) as { messages: { Subject: string }[] }).messages.map((m) => m.Subject);
    console.log('RENAME-SEND subjects=', subjects);
    expect(subjects.join(' ')).toContain('Sent Right Away');
  });

  test('signing order on, off, on within 1 s ends ON', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const box = page.locator('#signingOrder');
    await box.click();
    await box.click();
    await box.click();
    await page.waitForTimeout(SETTLE_MS);
    await expect(box).toHaveAttribute('aria-checked', 'true');
    expect((await readStored(draft.envelopeId)).signingOrder).toBe(DocumentSigningOrder.SEQUENTIAL);
  });

  test('title then settings dialog while the title save is on the wire', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    await page.route('**/api/trpc/envelope.update**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await route.continue();
    });
    await typeTitle(page, 'Wire Then Dialog');
    await page.waitForTimeout(1300);
    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await page.getByRole('checkbox', { name: CONFIDENTIAL }).click();
    await saveSettings(page);
    await page.waitForTimeout(6000);
    const stored = await readStored(draft.envelopeId);
    console.log('WIRE-DIALOG db=', JSON.stringify(stored));
    expect(stored).toMatchObject({ title: 'Wire Then Dialog', linkOnly: true });
    await expect(page.getByTestId('envelope-title-input')).toHaveValue('Wire Then Dialog');
    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.getByRole('checkbox', { name: CONFIDENTIAL })).toHaveAttribute('aria-checked', 'true');
  });
});
