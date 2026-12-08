import { prisma } from '@documenso/prisma';
import { seedBlankDocument } from '@documenso/prisma/seed/documents';
import { seedBlankTemplate } from '@documenso/prisma/seed/templates';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, type Page, test } from '@playwright/test';
import { DocumentSigningOrder, FieldType } from '@prisma/client';

import { apiSignin } from '../fixtures/authentication';
import {
  getEnvelopeEditorSettingsTrigger,
  openEmbeddedEnvelopeEditor,
  persistEmbeddedEnvelope,
} from '../fixtures/envelope-editor';
import { expectToastTextToBeVisible } from '../fixtures/generic';

/**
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

test.describe('editor autosave keeps every change of a burst', () => {
  test.setTimeout(150_000);
  test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

  test('signing order then title: both stored, only the first signer is emailed', async ({ page }) => {
    const draft = await openDraftInEditor(page);

    await turnSigningOrderOn(page);
    await page.waitForTimeout(300);
    await typeTitle(page, 'Ordered Contract');
    await page.waitForTimeout(SETTLE_MS);

    const stored = await readStored(draft.envelopeId);
    expect.soft(stored.signingOrder).toBe(DocumentSigningOrder.SEQUENTIAL);
    expect.soft(stored.title).toBe('Ordered Contract');

    await sendFromEditor(page);
    await expectOnlyFirstSignerEmailed(draft);
  });

  test('title then signing order: both stored, only the first signer is emailed', async ({ page }) => {
    const draft = await openDraftInEditor(page);

    await typeTitle(page, 'Renamed First');
    await page.waitForTimeout(300);
    await turnSigningOrderOn(page);
    await page.waitForTimeout(SETTLE_MS);

    const stored = await readStored(draft.envelopeId);
    expect.soft(stored.title).toBe('Renamed First');
    expect.soft(stored.signingOrder).toBe(DocumentSigningOrder.SEQUENTIAL);

    await sendFromEditor(page);
    await expectOnlyFirstSignerEmailed(draft);
  });

  test('title, signing order and a settings dialog change within 1 s: all three stored', async ({ page }) => {
    const draft = await openDraftInEditor(page);

    const startedAt = Date.now();
    await typeTitle(page, 'Burst Contract');
    await turnSigningOrderOn(page);
    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await page.getByRole('checkbox', { name: CONFIDENTIAL }).click();
    await page.getByRole('button', { name: 'Update' }).click();
    const burstMs = Date.now() - startedAt;

    await expectToastTextToBeVisible(page, 'Envelope updated');
    await page.waitForTimeout(SETTLE_MS);

    test.info().annotations.push({ type: 'burst', description: `${burstMs} ms from title to Update` });

    const stored = await readStored(draft.envelopeId);
    expect.soft(stored.title).toBe('Burst Contract');
    expect.soft(stored.signingOrder).toBe(DocumentSigningOrder.SEQUENTIAL);
    expect.soft(stored.linkOnly).toBe(true);

    await sendFromEditor(page);
    await expectOnlyFirstSignerEmailed(draft);
  });
});

test.describe('a title-only save keeps the editor copy of settings', () => {
  test('confidential, an email switch and the access rule survive a rename and an untouched settings save', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);

    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await page.getByRole('checkbox', { name: CONFIDENTIAL }).click();
    await expect(page.locator('#documentDeleted')).toHaveAttribute('aria-checked', 'true');
    await page.locator('#documentDeleted').click();
    await page.getByRole('button', { name: 'Security' }).click();
    await page.getByTestId('documentAccessSelectValue').click();
    await page.locator('[cmdk-item]').filter({ hasText: 'Require account' }).first().click();
    await page.getByTestId('envelope-editor-settings-dialog-header').click();
    await saveSettings(page);
    await page.waitForTimeout(2000);

    expect(await readStored(draft.envelopeId)).toMatchObject({
      linkOnly: true,
      documentDeleted: false,
      accessAuth: ['ACCOUNT'],
    });

    await typeTitle(page, 'Renamed Confidential');
    await page.waitForTimeout(SETTLE_MS);
    expect((await readStored(draft.envelopeId)).title).toBe('Renamed Confidential');

    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect.soft(page.getByRole('checkbox', { name: CONFIDENTIAL })).toHaveAttribute('aria-checked', 'true');
    await expect.soft(page.locator('#documentDeleted')).toHaveAttribute('aria-checked', 'false');
    await page.getByRole('button', { name: 'Security' }).click();
    await expect.soft(page.getByTestId('documentAccessSelectValue')).toContainText('Require account');
    await saveSettings(page);
    await page.waitForTimeout(2000);

    expect(await readStored(draft.envelopeId)).toMatchObject({
      title: 'Renamed Confidential',
      linkOnly: true,
      documentDeleted: false,
      accessAuth: ['ACCOUNT'],
    });
  });
});

test.describe('autosave edge cases', () => {
  test('a change made while a save is on the wire is stored, and the title is not reverted', async ({ page }) => {
    const draft = await openDraftInEditor(page);

    let delayedSaves = 0;
    await page.route('**/api/trpc/envelope.update**', async (route) => {
      delayedSaves++;
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await route.continue();
    });

    await typeTitle(page, 'On The Wire');
    // The first save leaves after 1 s and is held for 2.5 s; both changes below happen while it is held.
    await page.waitForTimeout(1500);
    await turnSigningOrderOn(page);
    await typeTitle(page, 'On The Wire Final');
    await page.waitForTimeout(8000);

    expect(delayedSaves).toBeGreaterThanOrEqual(2);
    expect(await readStored(draft.envelopeId)).toMatchObject({
      title: 'On The Wire Final',
      signingOrder: DocumentSigningOrder.SEQUENTIAL,
    });
    await expect(page.getByTestId('envelope-title-input')).toHaveValue('On The Wire Final');
  });

  test('after a failed save, the next save also carries the failed change', async ({ page }) => {
    // Known gap (test-autosave report, also on 2bb0cd642): a failed save is not retried, and the next
    // save carries only the newer change. Remove this line when the gap is closed.
    test.fail();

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

    await typeTitle(page, 'Lost In Failure');
    await expect(page.getByText('Save failed').first()).toBeVisible({ timeout: 10_000 });

    await turnSigningOrderOn(page);
    await page.waitForTimeout(SETTLE_MS);

    const stored = await readStored(draft.envelopeId);
    expect.soft(stored.signingOrder).toBe(DocumentSigningOrder.SEQUENTIAL);
    // The title shown in the editor is 'Lost In Failure'; it must not silently stay unsaved.
    await expect.soft(page.getByTestId('envelope-title-input')).toHaveValue('Lost In Failure');
    expect.soft(stored.title).toBe('Lost In Failure');
  });

  test('a rename right before closing the tab is saved', async ({ page }) => {
    const draft = await openDraftInEditor(page);

    await typeTitle(page, 'Closed Right Away');
    await page.close({ runBeforeUnload: true });
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

    expect((await readStored(draft.envelopeId)).title).toBe('Closed Right Away');
  });

  test('a rename right before leaving the editor through the app is saved', async ({ page }) => {
    const draft = await openDraftInEditor(page);

    await typeTitle(page, 'Left Through Link');
    await page.goto('/settings/profile');
    await page.waitForTimeout(SETTLE_MS);

    expect((await readStored(draft.envelopeId)).title).toBe('Left Through Link');
  });

  test('template editor: signing order then title, both stored', async ({ page }) => {
    const draft = await openDraftInEditor(page, 'template');

    await turnSigningOrderOn(page);
    await page.waitForTimeout(300);
    await typeTitle(page, 'Ordered Template');
    await page.waitForTimeout(SETTLE_MS);

    expect(await readStored(draft.envelopeId)).toMatchObject({
      title: 'Ordered Template',
      signingOrder: DocumentSigningOrder.SEQUENTIAL,
    });
  });

  test('embedded editor: a rename keeps the access rule and confidential option', async ({ page }) => {
    const surface = await openEmbeddedEnvelopeEditor(page, { envelopeType: 'DOCUMENT', mode: 'edit' });
    const envelopeId = surface.envelopeId ?? '';

    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await page.getByRole('checkbox', { name: CONFIDENTIAL }).click();
    await page.getByRole('button', { name: 'Security' }).click();
    await page.getByTestId('documentAccessSelectValue').click();
    await page.locator('[cmdk-item]').filter({ hasText: 'Require account' }).first().click();
    await page.getByTestId('envelope-editor-settings-dialog-header').click();
    await saveSettings(page, true);
    await page.waitForTimeout(1500);

    await typeTitle(page, 'Embedded Renamed');
    await page.waitForTimeout(SETTLE_MS);

    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect.soft(page.getByRole('checkbox', { name: CONFIDENTIAL })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: 'Security' }).click();
    await expect.soft(page.getByTestId('documentAccessSelectValue')).toContainText('Require account');
    await saveSettings(page, true);

    await persistEmbeddedEnvelope(surface);

    expect(await readStored(envelopeId)).toMatchObject({
      title: 'Embedded Renamed',
      linkOnly: true,
      accessAuth: ['ACCOUNT'],
    });
  });
});
