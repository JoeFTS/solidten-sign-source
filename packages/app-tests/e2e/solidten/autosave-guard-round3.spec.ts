import fs from 'node:fs';
import path from 'node:path';
import { prisma } from '@documenso/prisma';
import { seedBlankDocument } from '@documenso/prisma/seed/documents';
import { seedTemplate } from '@documenso/prisma/seed/templates';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, type Page, test } from '@playwright/test';

import { apiSignin } from '../fixtures/authentication';
import {
  getEnvelopeItemDropzoneInput,
  getEnvelopeItemRemoveButtons,
  getEnvelopeItemTitleInputs,
  getRecipientEmailInputs,
  getRecipientNameInputs,
  setRecipientEmail,
  setRecipientName,
} from '../fixtures/envelope-editor';
import { expectToastTextToBeVisible } from '../fixtures/generic';
import {
  banner,
  chooseConfidentialAndRequireAccount,
  closeSettings,
  MAIL_SINK_URL,
  openDraftInEditor,
  openSettings,
  RETRY_WINDOW_MS,
  readStored,
  searchMails,
  typeTitle,
} from './test-retry/retry-helpers';

/**
 * Round 3 (14768a658, tester test-guard3). The fix claims:
 * - N5/N2: a failed resync keeps the editor (no "404 Not found"), syncEnvelope throws, and the Send
 *   dialog says the server cannot be reached and keeps Send disabled until it is reopened.
 * - N4: when the resync undoes a failed recipient/field/content change, a 15 s toast says so.
 * The R/G/N tests of rounds 1-2 live in autosave-guard.spec.ts.
 */

const sendButton = (page: Page) => page.getByRole('button', { name: 'Send', exact: true });
const sendDialogHeading = (page: Page) => page.getByRole('heading', { name: 'Send Document' });
const unsavedNote = (page: Page) => page.getByTestId('envelope-distribute-unsaved');
const syncFailedNote = (page: Page) => page.getByTestId('envelope-distribute-sync-failed');
const notFound = (page: Page) => page.getByText('404 Not found');
const undoneToast = (page: Page) => page.getByText('A change was not saved', { exact: true });

const examplePdfBuffer = fs.readFileSync(path.join(__dirname, '../../../../assets/example.pdf'));

const openSendDialog = async (page: Page) => {
  await page.locator('button[title="Send Envelope"]').click();
  await expect(sendDialogHeading(page)).toBeVisible();
};

const closeSendDialog = async (page: Page) => {
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(sendDialogHeading(page)).toBeHidden();
};

const readRecipients = async (envelopeId: string) =>
  prisma.recipient.findMany({
    where: { envelopeId },
    orderBy: { signingOrder: 'asc' },
    select: { name: true, email: true },
  });

const screenRecipientNames = async (page: Page) =>
  getRecipientNameInputs(page).evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));

type TFault = {
  // A procedure in `down` answers 500; `all` aborts every tRPC request (network error, as a real outage).
  down: Record<string, boolean>;
  all: boolean;
  requests: Record<string, number>;
};

const faultProcedures = async (page: Page, procedures: string[]): Promise<TFault> => {
  const fault: TFault = { down: {}, all: false, requests: {} };

  for (const procedure of procedures) {
    fault.down[procedure] = true;
    fault.requests[procedure] = 0;
  }

  await page.route('**/api/trpc/**', async (route) => {
    const urlPath = new URL(route.request().url()).pathname;
    const hit = procedures.find((procedure) => urlPath.includes(procedure));

    if (hit) {
      fault.requests[hit]++;
    }

    if (fault.all) {
      await route.abort('failed');

      return;
    }

    if (hit && fault.down[hit]) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"forced"}' });

      return;
    }

    await route.fallback();
  });

  return fault;
};

const recordPageErrors = (page: Page) => {
  const errors: string[] = [];

  page.on('pageerror', (error) => errors.push(error.message));

  return errors;
};

test.describe('round 3: a failed resync keeps the editor and blocks Send', () => {
  test.setTimeout(240_000);
  test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

  test('N5: whole server down, title + Confidential + Require account failing, open Send: editor stays, Send blocked with the note; after recovery and reopen it goes out with all three', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.update', 'envelope.editor.get']);
    const pageErrors = recordPageErrors(page);

    fault.down['envelope.update'] = false;
    fault.down['envelope.editor.get'] = false;
    fault.all = true;
    await typeTitle(page, 'Outage Title');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    await openSettings(page);
    await chooseConfidentialAndRequireAccount(page);
    await page.getByRole('button', { name: 'Update' }).click();
    await expectToastTextToBeVisible(page, 'Not saved yet');
    await closeSettings(page);

    const updatesBeforeSend = fault.requests['envelope.update'];
    await openSendDialog(page);
    await expect(syncFailedNote(page)).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: test.info().outputPath('n5-send-in-full-outage.png') });

    const whileDown = {
      notFoundPage: await notFound(page).isVisible(),
      sendDialogOpen: await sendDialogHeading(page).isVisible(),
      sendDisabled: await sendButton(page).isDisabled(),
      syncFailedNoteText: await syncFailedNote(page).innerText(),
      unsavedNote: await unsavedNote(page).isVisible(),
      titleOnScreen: await page.getByTestId('envelope-title-input').inputValue(),
      bannerVisible: await banner(page).isVisible(),
    };

    // Enter in the subject must not send either (the update is still not stored).
    await page.locator('input[name="meta.subject"]').press('Enter');
    await page.waitForTimeout(3_000);
    const statusAfterEnterWhileDown = (await readStored(draft.envelopeId)).status;

    // The change keeps retrying while the dialog is open.
    await page.waitForTimeout(20_000);
    const updatesWhileDialogOpen = fault.requests['envelope.update'] - updatesBeforeSend;

    fault.all = false;
    const recoveryTimeline: string[] = [];

    for (let second = 0; second <= 90; second += 5) {
      const stored = await readStored(draft.envelopeId);
      const bannerVisible = await banner(page).isVisible();
      recoveryTimeline.push(
        `${second}s updates=${fault.requests['envelope.update']} banner=${bannerVisible} title=${stored.title}`,
      );

      if (!bannerVisible) {
        break;
      }

      await page.waitForTimeout(5_000);
    }

    console.log('N5 recovery timeline:', JSON.stringify(recoveryTimeline));
    await expect(banner(page)).toBeHidden({ timeout: 1_000 });
    const storedAfterRecovery = await readStored(draft.envelopeId);
    const sendDisabledAfterRecoveryDialogStillOpen = await sendButton(page).isDisabled();

    await closeSendDialog(page);
    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await expect(syncFailedNote(page)).toBeHidden();
    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');

    const result = {
      whileDown,
      statusAfterEnterWhileDown,
      updatesWhileDialogOpen,
      storedAfterRecovery,
      sendDisabledAfterRecoveryDialogStillOpen,
      pageErrors,
    };
    test.info().annotations.push({ type: 'N5', description: JSON.stringify(result) });
    console.log('N5:', JSON.stringify(result));

    expect(whileDown).toMatchObject({
      notFoundPage: false,
      sendDialogOpen: true,
      sendDisabled: true,
      titleOnScreen: 'Outage Title',
      bannerVisible: true,
    });
    expect(whileDown.syncFailedNoteText).toContain('We could not reach the server');
    expect(statusAfterEnterWhileDown).toBe('DRAFT');
    expect(updatesWhileDialogOpen).toBeGreaterThan(0);
    expect(storedAfterRecovery).toMatchObject({ title: 'Outage Title', linkOnly: true, accessAuth: ['ACCOUNT'] });

    const sent = await readStored(draft.envelopeId);
    expect(sent).toMatchObject({ status: 'PENDING', title: 'Outage Title', linkOnly: true, accessAuth: ['ACCOUNT'] });
    await expect
      .poll(async () => (await searchMails(draft.signerEmails[0])).subjects.join(' | '), { timeout: 90_000 })
      .toContain('Outage Title');
    expect(pageErrors).toEqual([]);
  });

  test('N2: recipient save failed and the reload fails: no 404, nothing undone, Send blocked; after recovery a reopen resyncs, says the change was undone, and Send works', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.recipient.set', 'envelope.editor.get']);

    await setRecipientName(page, 0, 'Failed Rename');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    await openSendDialog(page);
    await expect(syncFailedNote(page)).toBeVisible({ timeout: 30_000 });

    const whileDown = {
      notFoundPage: await notFound(page).isVisible(),
      sendDisabled: await sendButton(page).isDisabled(),
      namesOnScreen: await screenRecipientNames(page),
      bannerVisible: await banner(page).isVisible(),
      undoneToast: await undoneToast(page).isVisible(),
      storedNames: (await readRecipients(draft.envelopeId)).map((recipient) => recipient.name),
    };

    fault.down['envelope.recipient.set'] = false;
    fault.down['envelope.editor.get'] = false;
    await page.waitForTimeout(3_000);
    const sendDisabledWhileStillOpen = await sendButton(page).isDisabled();

    await closeSendDialog(page);
    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await expect(undoneToast(page)).toBeVisible();

    const afterReopen = {
      syncFailedNote: await syncFailedNote(page).isVisible(),
      namesOnScreen: await screenRecipientNames(page),
      storedNames: (await readRecipients(draft.envelopeId)).map((recipient) => recipient.name),
      bannerVisible: await banner(page).isVisible(),
    };

    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');

    const result = { whileDown, sendDisabledWhileStillOpen, afterReopen };
    test.info().annotations.push({ type: 'N2', description: JSON.stringify(result) });
    console.log('N2:', JSON.stringify(result));

    expect(whileDown).toMatchObject({
      notFoundPage: false,
      sendDisabled: true,
      namesOnScreen: ['Failed Rename', 'Signer 2'],
      bannerVisible: true,
      undoneToast: false,
      storedNames: ['Signer 1', 'Signer 2'],
    });
    expect(sendDisabledWhileStillOpen).toBe(true);
    expect(afterReopen).toMatchObject({
      syncFailedNote: false,
      namesOnScreen: ['Signer 1', 'Signer 2'],
      storedNames: ['Signer 1', 'Signer 2'],
      bannerVisible: false,
    });
    expect((await readStored(draft.envelopeId)).status).toBe('PENDING');
  });

  test('N2b: a recipient save failed once and recovered; only the reload is down: Send blocked with the note; works after reopen when the server is back', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.recipient.set', 'envelope.editor.get']);
    fault.down['envelope.editor.get'] = false;

    await setRecipientName(page, 0, 'Blip Rename');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    fault.down['envelope.recipient.set'] = false;
    fault.down['envelope.editor.get'] = true;

    await openSendDialog(page);
    await expect(syncFailedNote(page)).toBeVisible({ timeout: 30_000 });
    expect(await sendButton(page).isDisabled()).toBe(true);
    expect(await notFound(page).isVisible()).toBe(false);

    fault.down['envelope.editor.get'] = false;
    await closeSendDialog(page);
    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await expect(syncFailedNote(page)).toBeHidden();
    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');
    expect(await readStored(draft.envelopeId)).toMatchObject({
      status: 'PENDING',
      recipientNames: ['Signer 1', 'Signer 2'],
    });
  });

  test('N2c (observation): nothing failed, only the reload is down: opening Send does not resync, so no note and Send works', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.editor.get']);

    await openSendDialog(page);
    await page.waitForTimeout(10_000);

    const result = {
      editorGetRequests: fault.requests['envelope.editor.get'],
      syncFailedNote: await syncFailedNote(page).isVisible(),
      sendEnabled: await sendButton(page).isEnabled(),
      notFoundPage: await notFound(page).isVisible(),
    };
    test.info().annotations.push({ type: 'N2c', description: JSON.stringify(result) });
    console.log('N2c:', JSON.stringify(result));

    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');
    expect(result.notFoundPage).toBe(false);
    expect((await readStored(draft.envelopeId)).status).toBe('PENDING');
  });
});

test.describe('round 3: attacks on the sync-failed state', () => {
  test.setTimeout(240_000);
  test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

  // The Send button is disabled while `syncFailed`, but the form's submit handler does not look at
  // `syncFailed`; Enter in the subject submits the form (N3b of round 2). A failed recipient change
  // does not count as "not saved" (only the envelope saver does), so nothing stops the send.
  test('N6: corrected email fails, the reload fails too, Enter in the subject while "We could not reach the server" is shown: is the document sent?', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    await faultProcedures(page, ['envelope.recipient.set', 'envelope.editor.get']);
    const correctedEmail = `n6-corrected-${Date.now()}@example.com`;

    await setRecipientEmail(page, 0, correctedEmail);
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    await openSendDialog(page);
    await expect(syncFailedNote(page)).toBeVisible({ timeout: 30_000 });
    const sendDisabled = await sendButton(page).isDisabled();
    const emailOnScreen = await getRecipientEmailInputs(page).first().inputValue();

    await page.locator('input[name="meta.subject"]').click();
    await page.locator('input[name="meta.subject"]').press('Enter');
    await page.waitForTimeout(8_000);
    await page.screenshot({ path: test.info().outputPath('n6-after-enter.png'), fullPage: true });

    const stored = await readStored(draft.envelopeId);

    if (stored.status === 'PENDING') {
      await expect
        .poll(async () => (await searchMails(draft.signerEmails[0])).count, { timeout: 60_000 })
        .toBeGreaterThan(0);
    }

    const result = {
      sendDisabled,
      emailOnScreen,
      status: stored.status,
      storedEmails: (await readRecipients(draft.envelopeId)).map((recipient) => recipient.email),
      mailsToOld: (await searchMails(draft.signerEmails[0])).count,
      mailsToCorrected: (await searchMails(correctedEmail)).count,
      bannerVisible: await banner(page).isVisible(),
    };
    test.info().annotations.push({ type: 'N6', description: JSON.stringify(result) });
    console.log('N6:', JSON.stringify(result));

    expect(sendDisabled).toBe(true);
    expect(result.status, 'Enter must not send while the dialog says the server could not be reached').toBe('DRAFT');
  });

  test('N6b: whole outage, corrected email + title waiting, sync fails; the server comes back and the user presses Enter in the still-open dialog: where does the document go?', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.update']);
    const correctedEmail = `n6b-corrected-${Date.now()}@example.com`;

    fault.down['envelope.update'] = false;
    fault.all = true;
    await setRecipientEmail(page, 0, correctedEmail);
    await typeTitle(page, 'N6b Title');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    await openSendDialog(page);
    await expect(syncFailedNote(page)).toBeVisible({ timeout: 30_000 });

    fault.all = false;
    await page.waitForTimeout(2_000);
    await page.locator('input[name="meta.subject"]').click();
    await page.locator('input[name="meta.subject"]').press('Enter');
    await page.waitForTimeout(10_000);

    const stored = await readStored(draft.envelopeId);

    if (stored.status === 'PENDING') {
      await expect
        .poll(
          async () => (await searchMails(draft.signerEmails[0])).count + (await searchMails(correctedEmail)).count,
          {
            timeout: 60_000,
          },
        )
        .toBeGreaterThan(0);
    }

    const result = {
      status: stored.status,
      title: stored.title,
      emailOnScreen: await getRecipientEmailInputs(page).first().inputValue(),
      storedEmails: (await readRecipients(draft.envelopeId)).map((recipient) => recipient.email),
      mailsToOld: (await searchMails(draft.signerEmails[0])).count,
      mailsToCorrected: (await searchMails(correctedEmail)).count,
      bannerVisible: await banner(page).isVisible(),
      undoneToast: await undoneToast(page).isVisible(),
    };
    test.info().annotations.push({ type: 'N6b', description: JSON.stringify(result) });
    console.log('N6b:', JSON.stringify(result));

    expect(result.status, 'Enter must not send from a dialog whose resync failed').toBe('DRAFT');
  });

  test('N7: the document is deleted elsewhere while its editor is open; a failing change, open Send: what does the dialog say?', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.recipient.set']);

    await setRecipientName(page, 0, 'Rename Before Delete');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    fault.down['envelope.recipient.set'] = false;
    await prisma.envelope.delete({ where: { id: draft.envelopeId } });

    await openSendDialog(page);
    await expect(syncFailedNote(page)).toBeVisible({ timeout: 30_000 });
    const result = {
      notFoundPage: await notFound(page).isVisible(),
      sendDisabled: await sendButton(page).isDisabled(),
      note: await syncFailedNote(page).innerText(),
    };
    await closeSendDialog(page);
    await page.reload();
    await expect(notFound(page)).toBeVisible({ timeout: 15_000 });
    test.info().annotations.push({ type: 'N7', description: JSON.stringify(result) });
    console.log('N7:', JSON.stringify(result));
    expect(result.sendDisabled).toBe(true);
  });
});

test.describe('round 3: first load still shows 404', () => {
  test('a missing, a forbidden and a deleted document each show "404 Not found" on first load', async ({ page }) => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const { user, team } = await seedUser({ name: 'Owner', email: `r3-owner-${stamp}@example.com` });
    const { user: other, team: otherTeam } = await seedUser({ name: 'Other', email: `r3-other-${stamp}@example.com` });

    const forbidden = await seedBlankDocument(other, otherTeam.id, {
      internalVersion: 2,
      createDocumentOptions: { title: 'Not Yours' },
    });
    const deleted = await seedBlankDocument(user, team.id, {
      internalVersion: 2,
      createDocumentOptions: { title: 'Deleted Draft' },
    });
    await prisma.envelope.delete({ where: { id: deleted.id } });

    await apiSignin({ page, email: user.email, redirectPath: `/t/${team.url}/documents` });

    const results: Record<string, boolean> = {};

    for (const [label, id] of [
      ['missing', 'envelope_doesnotexist000000'],
      ['forbidden', forbidden.id],
      ['deleted', deleted.id],
    ] as const) {
      await page.goto(`/t/${team.url}/documents/${id}/edit`);
      await expect(notFound(page).or(page.getByTestId('envelope-title-input'))).toBeVisible({ timeout: 20_000 });
      results[label] = await notFound(page).isVisible();
    }

    console.log('404:', JSON.stringify(results));
    expect(results).toEqual({ missing: true, forbidden: true, deleted: true });
    await expect(page.getByText('Not Yours')).toHaveCount(0);
  });
});

test.describe('round 3: N4 toast', () => {
  test.setTimeout(180_000);
  test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

  test('N4: a corrected email fails, the server recovers, open Send: a toast says a change was undone, the banner goes, the screen matches the DB', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.recipient.set']);
    const correctedEmail = `n4-corrected-${Date.now()}@example.com`;

    await setRecipientEmail(page, 0, correctedEmail);
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    fault.down['envelope.recipient.set'] = false;
    await page.waitForTimeout(3_000);

    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await expect(undoneToast(page)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('n4-toast.png'), fullPage: true });

    const toastText = await page
      .locator('li[role="status"], [data-sonner-toast], [role="status"]')
      .filter({ hasText: 'A change was not saved' })
      .first()
      .innerText();
    const emailOnScreen = await getRecipientEmailInputs(page).first().inputValue();
    const stored = await readRecipients(draft.envelopeId);

    // The toast lasts 15 s: is it still there after 10 s, gone after 20 s?
    await page.waitForTimeout(10_000);
    const toastAfter10s = await undoneToast(page).isVisible();
    await page.waitForTimeout(10_000);
    const toastAfter20s = await undoneToast(page).isVisible();

    const result = {
      toastText,
      toastNamesTheEmail: toastText.includes(correctedEmail) || toastText.includes(draft.signerEmails[0]),
      bannerVisible: await banner(page).isVisible(),
      emailOnScreen,
      storedEmail: stored[0].email,
      toastAfter10s,
      toastAfter20s,
    };
    test.info().annotations.push({ type: 'N4', description: JSON.stringify(result) });
    console.log('N4:', JSON.stringify(result));

    expect(result.toastText).toContain('Check the recipients and fields before you send');
    expect(result.bannerVisible).toBe(false);
    expect(result.emailOnScreen).toBe(result.storedEmail);
    expect(result.storedEmail).toBe(draft.signerEmails[0]);
  });

  test('N4b: a failed save of the title only (not recipients) and recovery: no "change was undone" toast', async ({
    page,
  }) => {
    await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.update']);

    await typeTitle(page, 'Only Title Failed');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    await openSendDialog(page);
    fault.down['envelope.update'] = false;
    await expect(banner(page)).toBeHidden({ timeout: RETRY_WINDOW_MS });
    await closeSendDialog(page);
    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await page.waitForTimeout(2_000);
    expect(await undoneToast(page).isVisible()).toBe(false);
  });
});

test.describe('round 3: items in the upload step while the reload fails', () => {
  test.setTimeout(180_000);

  test('add and delete a document item while envelope.editor.get fails: no crash, no 404, the list matches the DB', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const pageErrors = recordPageErrors(page);
    const fault = await faultProcedures(page, ['envelope.editor.get']);

    await expect(getEnvelopeItemTitleInputs(page)).toHaveCount(1);
    await getEnvelopeItemDropzoneInput(page).setInputFiles([
      { name: 'r3-added.pdf', mimeType: 'application/pdf', buffer: examplePdfBuffer },
    ]);
    await expect(getEnvelopeItemTitleInputs(page)).toHaveCount(2, { timeout: 30_000 });
    const afterAdd = await prisma.envelopeItem.count({ where: { envelopeId: draft.envelopeId } });

    await getEnvelopeItemRemoveButtons(page).last().click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(getEnvelopeItemTitleInputs(page)).toHaveCount(1, { timeout: 30_000 });
    await page.waitForTimeout(3_000);
    const afterDelete = await prisma.envelopeItem.count({ where: { envelopeId: draft.envelopeId } });

    const result = {
      afterAdd,
      afterDelete,
      editorGetRequests: fault.requests['envelope.editor.get'],
      notFoundPage: await notFound(page).isVisible(),
      bannerVisible: await banner(page).isVisible(),
      pageErrors,
    };
    test.info().annotations.push({ type: 'items', description: JSON.stringify(result) });
    console.log('items:', JSON.stringify(result));

    expect(result).toMatchObject({ afterAdd: 2, afterDelete: 1, notFoundPage: false, pageErrors: [] });

    // Then Send, with the reload still down (nothing failed, so no resync): it works.
    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
  });
});

test.describe('round 3: the real other syncEnvelope callers (template direct link create/delete)', () => {
  test.setTimeout(180_000);

  // 14768a658 says "other syncEnvelope callers (item create/delete) catch it". In the code the only
  // other callers are the template direct link dialog's onCreateSuccess / onDeleteSuccess.
  test('direct link created while envelope.editor.get fails: no crash, no 404; then a recipient edit on the editor copy that missed the reload', async ({
    page,
  }) => {
    const pageErrors = recordPageErrors(page);
    const { user, team } = await seedUser();
    const template = await seedTemplate({
      title: `R3 Direct Link ${Date.now()}`,
      userId: user.id,
      teamId: team.id,
      internalVersion: 2,
    });

    await apiSignin({ page, email: user.email, redirectPath: `/t/${team.url}/templates/${template.id}/edit` });
    await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
    const namesBefore = await screenRecipientNames(page);

    const fault = await faultProcedures(page, ['envelope.editor.get']);

    await page.locator('button[title="Direct Link"]').click();
    await page.getByRole('button', { name: 'Enable direct link signing' }).click();
    await page.getByRole('button', { name: 'Create one automatically' }).click();
    await expect(page.getByRole('heading', { name: 'Direct Link Signing' })).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(10_000);

    const afterCreate = {
      notFoundPage: await notFound(page).isVisible(),
      editorGetRequests: fault.requests['envelope.editor.get'],
      directLink: await prisma.templateDirectLink.findFirst({ where: { envelopeId: template.id } }),
      storedRecipients: await prisma.recipient.findMany({
        where: { envelopeId: template.id },
        select: { id: true, name: true, email: true },
      }),
    };

    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading', { name: 'Direct Link Signing' })).toBeHidden();
    const namesOnScreenAfterCreate = await screenRecipientNames(page);

    // The reload is still down. A recipient edit now saves the editor's recipient list, which never
    // learnt about the direct link recipient.
    await setRecipientName(page, 0, 'Edited After Link');
    await page.waitForTimeout(5_000);

    const afterEdit = {
      bannerVisible: await banner(page).isVisible(),
      storedRecipients: await prisma.recipient.findMany({
        where: { envelopeId: template.id },
        select: { id: true, name: true, email: true },
      }),
      directLink: await prisma.templateDirectLink.findFirst({ where: { envelopeId: template.id } }),
    };

    const result = { namesBefore, afterCreate, namesOnScreenAfterCreate, afterEdit, pageErrors };
    test.info().annotations.push({ type: 'directLink', description: JSON.stringify(result) });
    console.log('directLink:', JSON.stringify(result));

    expect(afterCreate.notFoundPage).toBe(false);
    expect(afterCreate.directLink?.enabled).toBe(true);
    expect(pageErrors).toEqual([]);
    expect(afterEdit.directLink, 'the direct link must survive a recipient edit').not.toBeNull();
    expect(
      afterEdit.storedRecipients.some((recipient) => recipient.id === afterEdit.directLink?.directTemplateRecipientId),
      'the direct link recipient must survive a recipient edit',
    ).toBe(true);
  });
});
