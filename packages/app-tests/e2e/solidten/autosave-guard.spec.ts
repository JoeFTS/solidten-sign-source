import { prisma } from '@documenso/prisma';
import { expect, type Page, test } from '@playwright/test';

import {
  clickEnvelopeEditorStep,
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
  simulateOutage,
  typeTitle,
} from './test-retry/retry-helpers';

/**
 * Solid Ten Sign: the guards around a change that is not stored yet (d7bd2138c, findings R1-R3 of
 * test-retry): Send is impossible while a change is failing, leaving the editor inside the app asks
 * first, and the settings dialog says "Not saved yet".
 *
 * The outage is simulated in the browser (every envelope.update request fails with a 500 while
 * `outage.down` is true), as in autosave-retry.spec.ts.
 */

const sendButton = (page: Page) => page.getByRole('button', { name: 'Send', exact: true });
const sendDialogHeading = (page: Page) => page.getByRole('heading', { name: 'Send Document' });
const unsavedNote = (page: Page) => page.getByTestId('envelope-distribute-unsaved');

const recordDialogs = (page: Page, answer: 'accept' | 'dismiss') => {
  const dialogs: string[] = [];

  page.on('dialog', async (dialog) => {
    dialogs.push(`${dialog.type()}: ${dialog.message()}`);

    if (answer === 'accept') {
      await dialog.accept();
    } else {
      await dialog.dismiss();
    }
  });

  return dialogs;
};

const failTitleAndProtection = async (page: Page, title: string) => {
  await typeTitle(page, title);
  await openSettings(page);
  await chooseConfidentialAndRequireAccount(page);
  await page.getByRole('button', { name: 'Update' }).click();
  await expectToastTextToBeVisible(page, 'Not saved yet');
  await closeSettings(page);
  await expect(banner(page)).toBeVisible();
};

test.describe('Send is guarded while a change is not stored', () => {
  test.setTimeout(180_000);
  test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

  test('R1: Send is disabled while title, access rule and Confidential fail; after recovery the email and DB carry them', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await failTitleAndProtection(page, 'Protected Title');

    await page.locator('button[title="Send Envelope"]').click();
    await expect(sendDialogHeading(page)).toBeVisible();
    await expect(unsavedNote(page)).toBeVisible({ timeout: 15_000 });
    await expect(sendButton(page)).toBeDisabled();

    // The resync keeps the waiting change on screen: the subject and the header show the new title.
    await expect(page.getByTestId('envelope-title-input')).toHaveValue('Protected Title');
    // The subject placeholder comes from the server (stored title); see G3 below.
    const subject = page.locator('input[name="meta.subject"]');
    await expect(subject).toBeVisible();

    await page.screenshot({ path: test.info().outputPath('send-dialog-while-failing.png') });

    // Implicit submission (Enter in a field) must not send either.
    await subject.click();
    await subject.press('Enter');

    await sendButton(page)
      .click({ force: true })
      .catch(() => undefined);
    await page.waitForTimeout(2_000);
    expect((await readStored(draft.envelopeId)).status).toBe('DRAFT');

    outage.down = false;
    await expect(unsavedNote(page)).toBeHidden({ timeout: RETRY_WINDOW_MS });
    await expect(sendButton(page)).toBeEnabled();

    test.info().annotations.push({
      type: 'subject placeholder after recovery',
      description: String(await subject.getAttribute('placeholder')),
    });
    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');

    const stored = await readStored(draft.envelopeId);
    expect(stored).toMatchObject({
      status: 'PENDING',
      title: 'Protected Title',
      linkOnly: true,
      accessAuth: ['ACCOUNT'],
    });

    await expect
      .poll(async () => (await searchMails(draft.signerEmails[0])).subjects.join(' | '), { timeout: 90_000 })
      .toContain('Protected Title');
  });

  test('Schedule send is refused while a change is failing', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    await simulateOutage(page);

    await typeTitle(page, 'Scheduled While Failing');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    await page.locator('button[title="Send Envelope"]').click();
    await expect(sendDialogHeading(page)).toBeVisible();
    await page.getByTestId('schedule-send-fields').getByRole('switch').click();

    const scheduleButton = page.getByRole('button', { name: 'Schedule', exact: true });
    await expect(scheduleButton).toBeVisible();
    await expect(scheduleButton).toBeDisabled();
    await scheduleButton.click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(2_000);

    const stored = await readStored(draft.envelopeId);
    expect(stored.status).toBe('DRAFT');
    expect(stored.title).toBe('Retry Original');
  });

  test('a normal pending change made just before Send is stored before the send, without a refusal or delay', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);

    await typeTitle(page, 'Typed Just Before Send');
    await page.locator('button[title="Send Envelope"]').click();
    await expect(sendDialogHeading(page)).toBeVisible();

    const started = Date.now();
    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');
    const elapsedMs = Date.now() - started;
    test.info().annotations.push({ type: 'send click to toast (ms)', description: String(elapsedMs) });

    expect(elapsedMs).toBeLessThan(5_000);
    await expect(page.getByTestId('envelope-distribute-error')).toHaveCount(0);

    const stored = await readStored(draft.envelopeId);
    expect(stored).toMatchObject({ status: 'PENDING', title: 'Typed Just Before Send' });

    await expect
      .poll(async () => (await searchMails(draft.signerEmails[0])).subjects.join(' | '), { timeout: 90_000 })
      .toContain('Typed Just Before Send');
  });

  test('after a successful Send the redirect out of the editor is not blocked', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const dialogs = recordDialogs(page, 'dismiss');

    await page.locator('button[title="Send Envelope"]').click();
    await expect(sendDialogHeading(page)).toBeVisible();
    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');
    await page.waitForURL((url) => !url.pathname.endsWith('/edit'), { timeout: 15_000 });

    expect(page.url()).toContain(draft.envelopeId);
    expect(dialogs).toEqual([]);
  });
});

test.describe('leaving the editor inside the app while a change is not stored', () => {
  test.setTimeout(180_000);

  test('R2: Cancel keeps you in the editor and the change is still retried and stored', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);
    const dialogs = recordDialogs(page, 'dismiss');

    await typeTitle(page, 'Kept After Cancel');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    await page.getByRole('link', { name: /Return to documents/i }).click();
    await expect.poll(() => dialogs.length).toBe(1);
    expect(dialogs[0]).toMatch(/^confirm: Some changes are not saved yet/);
    await page.waitForTimeout(1_000);
    expect(new URL(page.url()).pathname).toMatch(/\/edit$/);
    await expect(banner(page)).toBeVisible();

    // The logo link (another in-app link) asks too.
    await page.locator('nav a[href="/"]').first().click();
    await expect.poll(() => dialogs.length).toBe(2);
    expect(new URL(page.url()).pathname).toMatch(/\/edit$/);

    outage.down = false;
    await expect
      .poll(async () => (await readStored(draft.envelopeId)).title, { timeout: RETRY_WINDOW_MS })
      .toBe('Kept After Cancel');
    await expect(banner(page)).toBeHidden({ timeout: 5_000 });
  });

  test('R2: OK while the server is still down leaves; the one last send fails, so the change is lost (documented)', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);
    const dialogs = recordDialogs(page, 'accept');

    await typeTitle(page, 'Left While Down');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    // Wait until the retry is queued again (not on the wire), so the change is the one waiting.
    await page.waitForTimeout(2_000);
    const requestsBeforeLeaving = outage.requests;

    await page.getByRole('link', { name: /Return to documents/i }).click();
    await page.waitForURL((url) => !url.pathname.endsWith('/edit'), { timeout: 15_000 });
    expect(dialogs).toHaveLength(1);

    await page.waitForTimeout(2_000);
    const lastSends = outage.requests - requestsBeforeLeaving;
    outage.down = false;
    await page.waitForTimeout(RETRY_WINDOW_MS);

    test.info().annotations.push({ type: 'sends after leaving', description: String(lastSends) });
    test.info().annotations.push({ type: 'requests after recovery', description: String(outage.requests) });
    expect(lastSends).toBe(1);
    expect((await readStored(draft.envelopeId)).title).toBe('Retry Original');
  });

  test('R2: OK after the server recovered (retry not yet due) leaves and the change is stored once', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);
    const dialogs = recordDialogs(page, 'accept');

    await typeTitle(page, 'Left After Recovery');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(1_000);
    outage.down = false;
    const requestsBeforeLeaving = outage.requests;

    await page.getByRole('link', { name: /Return to documents/i }).click();
    await page.waitForURL((url) => !url.pathname.endsWith('/edit'), { timeout: 15_000 });
    expect(dialogs).toHaveLength(1);

    await expect
      .poll(async () => (await readStored(draft.envelopeId)).title, { timeout: 10_000 })
      .toBe('Left After Recovery');
    await page.waitForTimeout(15_000);
    expect(outage.requests - requestsBeforeLeaving).toBe(1);
  });

  test('no prompt for step changes while failing, and none when everything is saved', async ({ page }) => {
    await openDraftInEditor(page);
    const outage = await simulateOutage(page);
    const dialogs = recordDialogs(page, 'dismiss');

    await typeTitle(page, 'Steps While Failing');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    await clickEnvelopeEditorStep(page, 'addFields');
    await expect(page).toHaveURL(/step=addFields/);
    await clickEnvelopeEditorStep(page, 'preview');
    await expect(page).toHaveURL(/step=preview/);
    await clickEnvelopeEditorStep(page, 'upload');
    await expect(page).not.toHaveURL(/step=preview/);
    expect(new URL(page.url()).pathname).toMatch(/\/edit$/);
    expect(dialogs).toEqual([]);

    outage.down = false;
    await expect(banner(page)).toBeHidden({ timeout: RETRY_WINDOW_MS });

    await page.getByRole('link', { name: /Return to documents/i }).click();
    await page.waitForURL((url) => !url.pathname.endsWith('/edit'), { timeout: 15_000 });
    expect(dialogs).toEqual([]);
  });

  test('template editor: leaving with a failing change asks; Cancel keeps it', async ({ page }) => {
    const draft = await openDraftInEditor(page, 'template');
    const outage = await simulateOutage(page);
    const dialogs = recordDialogs(page, 'dismiss');

    await expect(page.locator('button[title="Send Envelope"]')).toHaveCount(0);

    await typeTitle(page, 'Template Kept');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    await page.getByRole('link', { name: /Return to templates/i }).click();
    await expect.poll(() => dialogs.length).toBe(1);
    expect(new URL(page.url()).pathname).toMatch(/\/edit$/);

    outage.down = false;
    await expect
      .poll(async () => (await readStored(draft.envelopeId)).title, { timeout: RETRY_WINDOW_MS })
      .toBe('Template Kept');
  });
});

test.describe('settings dialog text', () => {
  test.setTimeout(120_000);

  test('R3: a failed settings save says "Not saved yet", not "try again later"', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await openSettings(page);
    await chooseConfidentialAndRequireAccount(page);
    await page.getByRole('button', { name: 'Update' }).click();

    await expectToastTextToBeVisible(page, 'Not saved yet');
    await expect(
      page.getByText(/We will keep trying, and your settings are saved as soon as it answers/).first(),
    ).toBeVisible();
    await expect(page.getByText(/Please try again later/)).toHaveCount(0);
    await expect(page.getByText('Envelope updated')).toHaveCount(0);

    await closeSettings(page);
    outage.down = false;
    await expect
      .poll(async () => (await readStored(draft.envelopeId)).accessAuth, { timeout: RETRY_WINDOW_MS })
      .toEqual(['ACCOUNT']);
  });
});

/**
 * Round 2 (601f703a5). G1-G4 were the open findings of test-guard; the fix claims G1, G2, G4 and the
 * after-recovery half of G3. The N tests attack what the fix changed: only the envelope saver now
 * blocks Send, the resync clears the recipient/field/content flags, an in-flight save counts, and a
 * closed editor never retries.
 */

type TFault = {
  down: Record<string, boolean>;
  holdMs: Record<string, number>;
  requests: Record<string, number>;
};

// Every request whose tRPC path contains one of `procedures` is counted, optionally held, and
// answered with a 500 while that procedure is "down".
const faultProcedures = async (page: Page, procedures: string[]): Promise<TFault> => {
  const fault: TFault = { down: {}, holdMs: {}, requests: {} };

  for (const procedure of procedures) {
    fault.down[procedure] = true;
    fault.holdMs[procedure] = 0;
    fault.requests[procedure] = 0;
  }

  await page.route('**/api/trpc/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const hit = procedures.find((procedure) => path.includes(procedure));

    if (!hit) {
      await route.fallback();

      return;
    }

    fault.requests[hit]++;

    if (fault.holdMs[hit]) {
      await new Promise((resolve) => setTimeout(resolve, fault.holdMs[hit]));
    }

    if (fault.down[hit]) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"forced"}' });

      return;
    }

    await route.fallback();
  });

  return fault;
};

const readRecipients = async (envelopeId: string) =>
  prisma.recipient.findMany({
    where: { envelopeId },
    orderBy: { signingOrder: 'asc' },
    select: { name: true, email: true },
  });

const screenRecipientNames = async (page: Page) =>
  getRecipientNameInputs(page).evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));

const openSendDialog = async (page: Page) => {
  await page.locator('button[title="Send Envelope"]').click();
  await expect(sendDialogHeading(page)).toBeVisible();
};

test.describe('round 2: findings of test-guard after 601f703a5', () => {
  test.setTimeout(180_000);
  test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

  test('G1: a recipient save that failed once, then the server recovered: Send is possible and the screen shows what is stored', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.recipient.set']);
    const dialogs = recordDialogs(page, 'dismiss');

    await setRecipientName(page, 0, 'Renamed While Down');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    fault.down['envelope.recipient.set'] = false;
    await page.waitForTimeout(5_000);

    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await expect(unsavedNote(page)).toBeHidden();
    await page.screenshot({ path: test.info().outputPath('send-after-recipient-failure.png') });
    await page.getByRole('button', { name: 'Cancel' }).click();

    const result = {
      bannerAfterResync: await banner(page).isVisible(),
      namesOnScreen: await screenRecipientNames(page),
      storedNames: (await readRecipients(draft.envelopeId)).map((recipient) => recipient.name),
      recipientRequests: fault.requests['envelope.recipient.set'],
    };

    await page.getByRole('link', { name: /Return to documents/i }).click();
    await page.waitForURL((url) => !url.pathname.endsWith('/edit'), { timeout: 15_000 });

    test.info().annotations.push({ type: 'G1', description: JSON.stringify({ ...result, dialogs }) });
    console.log('G1:', JSON.stringify({ ...result, dialogs }));

    // The failed rename is not retried: the resync shows the stored copy, so the banner goes.
    expect(result.bannerAfterResync).toBe(false);
    expect(result.namesOnScreen).toEqual(result.storedNames);
    expect(dialogs).toEqual([]);
  });

  test('G2: a closed editor does not overwrite a newer title with its old failed change', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page, { holdMs: 8_000 });
    const dialogs = recordDialogs(page, 'accept');

    await typeTitle(page, 'Zombie Title');
    // The first save is held on the wire for 8 s and then fails. Leave while it is held.
    await page.waitForTimeout(2_500);

    await page.getByRole('link', { name: /Return to documents/i }).click();
    await page.waitForURL((url) => !url.pathname.endsWith('/edit'), { timeout: 15_000 });
    const requestsAtLeave = outage.requests;

    await page.waitForTimeout(10_000);
    outage.down = false;
    const titleAfterFailure = (await readStored(draft.envelopeId)).title;

    await page.goBack();
    await expect(page).toHaveURL(/\/edit/);
    await expect(page.getByTestId('envelope-title-input')).toBeVisible();
    await typeTitle(page, 'Newer Title');
    await expect.poll(async () => (await readStored(draft.envelopeId)).title, { timeout: 20_000 }).toBe('Newer Title');
    const requestsAfterNewer = outage.requests;

    await page.waitForTimeout(40_000);

    const result = {
      leavePrompts: dialogs.length,
      requestsAtLeave,
      titleAfterFailure,
      requestsAfterNewer,
      requestsTotal: outage.requests,
      finalTitle: (await readStored(draft.envelopeId)).title,
    };
    test.info().annotations.push({ type: 'G2', description: JSON.stringify(result) });
    console.log('G2:', JSON.stringify(result));

    expect(result.finalTitle).toBe('Newer Title');
    // Nothing is sent after the newer title: the closed editor stays quiet.
    expect(result.requestsTotal).toBe(requestsAfterNewer);
  });

  // Not claimed by 601f703a5: while the title is failing, the placeholder is the server's stored title.
  test.fail(
    'G3a: Send dialog opened while the title is failing: the subject placeholder shows the new title',
    async ({ page }) => {
      await openDraftInEditor(page);
      await simulateOutage(page);

      await typeTitle(page, 'Placeholder Title');
      await expect(banner(page)).toBeVisible({ timeout: 10_000 });
      await openSendDialog(page);
      await expect(unsavedNote(page)).toBeVisible({ timeout: 15_000 });

      const subject = page.locator('input[name="meta.subject"]');
      await expect(subject).toHaveAttribute('placeholder', /Placeholder Title/, { timeout: 3_000 });
    },
  );

  test('G3b: Send dialog left open while the title is failing; once it is stored the placeholder shows it, and the email too', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await typeTitle(page, 'Placeholder Title');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    await openSendDialog(page);
    await expect(unsavedNote(page)).toBeVisible({ timeout: 15_000 });

    const subject = page.locator('input[name="meta.subject"]');
    const placeholderWhileFailing = await subject.getAttribute('placeholder');

    outage.down = false;
    await expect(unsavedNote(page)).toBeHidden({ timeout: RETRY_WINDOW_MS });
    await expect(subject).toHaveAttribute('placeholder', /Placeholder Title/, { timeout: 10_000 });
    test
      .info()
      .annotations.push({ type: 'G3b placeholder while failing', description: String(placeholderWhileFailing) });

    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');
    await expect
      .poll(async () => (await searchMails(draft.signerEmails[0])).subjects.join(' | '), { timeout: 90_000 })
      .toContain('Placeholder Title');
  });

  test('G3c: after recovery, closing and reopening the Send dialog shows the stored new title', async ({ page }) => {
    await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await typeTitle(page, 'Reopened Title');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    await openSendDialog(page);
    await expect(unsavedNote(page)).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Cancel' }).click();

    outage.down = false;
    await expect(banner(page)).toBeHidden({ timeout: RETRY_WINDOW_MS });

    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await expect(page.locator('input[name="meta.subject"]')).toHaveAttribute('placeholder', /Reopened Title/, {
      timeout: 10_000,
    });
  });

  test('G4: a normal (not failed) change typed just before leaving: no prompt, and it is stored', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const dialogs = recordDialogs(page, 'accept');

    await typeTitle(page, 'Typed Then Left');
    await page.getByRole('link', { name: /Return to documents/i }).click();
    await page.waitForURL((url) => !url.pathname.endsWith('/edit'), { timeout: 15_000 });

    await expect
      .poll(async () => (await readStored(draft.envelopeId)).title, { timeout: 10_000 })
      .toBe('Typed Then Left');
    expect(dialogs).toEqual([]);
  });
});

test.describe('round 2: new risks of 601f703a5', () => {
  test.setTimeout(240_000);
  test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

  test('N1: recipient and title fail together: Send stays blocked until the title is stored; then it goes out with the title', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.recipient.set', 'envelope.update']);

    await setRecipientName(page, 0, 'Both Down Name');
    await page.waitForTimeout(2_500);
    await typeTitle(page, 'Both Down Title');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(1_500);

    await openSendDialog(page);
    await expect(unsavedNote(page)).toBeVisible({ timeout: 15_000 });
    await expect(sendButton(page)).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Recipients recover, the title is still failing: still blocked, banner still there.
    fault.down['envelope.recipient.set'] = false;
    await openSendDialog(page);
    await expect(unsavedNote(page)).toBeVisible({ timeout: 15_000 });
    await expect(sendButton(page)).toBeDisabled();
    await expect(banner(page)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();

    fault.down['envelope.update'] = false;
    await expect(banner(page)).toBeHidden({ timeout: RETRY_WINDOW_MS });

    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await expect(unsavedNote(page)).toBeHidden();
    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');

    const stored = await readStored(draft.envelopeId);
    test.info().annotations.push({ type: 'N1 stored', description: JSON.stringify(stored) });
    console.log('N1:', JSON.stringify(stored));
    expect(stored).toMatchObject({ status: 'PENDING', title: 'Both Down Title' });
    await expect
      .poll(async () => (await searchMails(draft.signerEmails[0])).subjects.join(' | '), { timeout: 90_000 })
      .toContain('Both Down Title');
  });

  // N2 (pre-existing upstream, also on eac14f000): fixed by 14768a658 (the page keeps the editor when a
  // reload fails). Was test.fail in round 2.
  test('N2: the resync fails (server still down) when opening Send: the editor stays open and no stored change is undone', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);

    await setRecipientName(page, 1, 'Saved Before Outage');
    await expect
      .poll(async () => (await readRecipients(draft.envelopeId)).map((recipient) => recipient.name), {
        timeout: 15_000,
      })
      .toEqual(['Signer 1', 'Saved Before Outage']);

    const fault = await faultProcedures(page, ['envelope.recipient.set', 'envelope.editor.get']);

    await setRecipientName(page, 0, 'Failed Rename');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    await openSendDialog(page);
    // The provider's reload is retried by react-query (about 7 s) before it gives up.
    await page.waitForTimeout(15_000);
    await page.screenshot({ path: test.info().outputPath('send-after-failed-resync.png') });

    const result = {
      notFoundPage: await page.getByText('404 Not found').isVisible(),
      sendDialogOpen: await sendDialogHeading(page).isVisible(),
      editorGetRequests: fault.requests['envelope.editor.get'],
      storedNames: (await readRecipients(draft.envelopeId)).map((recipient) => recipient.name),
    };
    test.info().annotations.push({ type: 'N2', description: JSON.stringify(result) });
    console.log('N2:', JSON.stringify(result));

    expect(result.storedNames).toEqual(['Signer 1', 'Saved Before Outage']);
    expect(result.notFoundPage, 'a failed reload must not replace the editor with "404 Not found"').toBe(false);
  });

  // N5 (pre-existing, same cause as N2): fixed by 14768a658. Was test.fail in round 2.
  test('N5: whole server down (every request fails): title + Confidential + Require account failing, user opens Send, server comes back: the change is stored or still on screen', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const outage = { down: false, requests: 0 };

    await page.route('**/api/trpc/**', async (route) => {
      if (!outage.down) {
        await route.fallback();

        return;
      }

      outage.requests++;
      await route.abort('failed');
    });

    outage.down = true;
    await typeTitle(page, 'Outage Title');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    await openSettings(page);
    await chooseConfidentialAndRequireAccount(page);
    await page.getByRole('button', { name: 'Update' }).click();
    await expectToastTextToBeVisible(page, 'Not saved yet');
    await closeSettings(page);

    await openSendDialog(page);
    await page.waitForTimeout(15_000);
    await page.screenshot({ path: test.info().outputPath('send-in-full-outage.png') });

    const whileDown = {
      notFoundPage: await page.getByText('404 Not found').isVisible(),
      sendDialogOpen: await sendDialogHeading(page).isVisible(),
      unsavedNote: await unsavedNote(page).isVisible(),
    };

    outage.down = false;
    await page.waitForTimeout(RETRY_WINDOW_MS);

    const storedAfterRecovery = await readStored(draft.envelopeId);

    // The user gets back to the editor the way the page offers (Go Back), or by reloading it.
    await page.goto(`/t/${draft.teamUrl}/documents/${draft.envelopeId}/edit?step=uploadAndRecipients`);
    await expect(page.getByTestId('envelope-title-input')).toBeVisible();
    const titleOnScreenAfterReturn = await page.getByTestId('envelope-title-input').inputValue();
    const bannerAfterReturn = await banner(page).isVisible();

    const result = { whileDown, storedAfterRecovery, titleOnScreenAfterReturn, bannerAfterReturn };
    test.info().annotations.push({ type: 'N5', description: JSON.stringify(result) });
    console.log('N5:', JSON.stringify(result));

    expect(storedAfterRecovery).toMatchObject({ title: 'Outage Title', linkOnly: true, accessAuth: ['ACCOUNT'] });
  });

  test('N3a: an envelope save on the wire when Send is opened: Send waits for it, no false refusal, the new title goes out', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.update']);
    fault.down['envelope.update'] = false;
    fault.holdMs['envelope.update'] = 4_000;

    await typeTitle(page, 'In Flight Title');
    // The debounce (1 s) has sent the save; it is held on the wire for 4 s.
    await page.waitForTimeout(1_400);
    expect(fault.requests['envelope.update']).toBe(1);

    await openSendDialog(page);
    const started = Date.now();
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');
    const elapsedMs = Date.now() - started;

    await expect(page.getByTestId('envelope-distribute-error')).toHaveCount(0);
    const stored = await readStored(draft.envelopeId);
    test.info().annotations.push({
      type: 'N3a',
      description: JSON.stringify({ elapsedMs, stored, requests: fault.requests['envelope.update'] }),
    });
    expect(stored).toMatchObject({ status: 'PENDING', title: 'In Flight Title' });
    await expect
      .poll(async () => (await searchMails(draft.signerEmails[0])).subjects.join(' | '), { timeout: 90_000 })
      .toContain('In Flight Title');
  });

  test('N3b: Enter in the subject while the dialog still syncs an in-flight save: if it sends, it sends only after the save is stored', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.update']);
    fault.down['envelope.update'] = false;
    fault.holdMs['envelope.update'] = 4_000;

    await typeTitle(page, 'Enter While Syncing');
    await page.waitForTimeout(1_400);

    await openSendDialog(page);
    const sendDisabledAtEnter = await sendButton(page).isDisabled();
    const subject = page.locator('input[name="meta.subject"]');
    await subject.click();
    await subject.press('Enter');

    await page.waitForTimeout(8_000);
    const stored = await readStored(draft.envelopeId);
    const result = { sendDisabledAtEnter, stored };
    test.info().annotations.push({ type: 'N3b', description: JSON.stringify(result) });
    console.log('N3b:', JSON.stringify(result));

    if (stored.status === 'PENDING') {
      expect(stored.title).toBe('Enter While Syncing');
      await expect
        .poll(async () => (await searchMails(draft.signerEmails[0])).subjects.join(' | '), { timeout: 90_000 })
        .toContain('Enter While Syncing');
    }
  });

  test('N4: a recipient email change fails, the server recovers, the user opens Send: who gets the document, and what does the screen say?', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const fault = await faultProcedures(page, ['envelope.recipient.set']);
    const correctedEmail = `corrected-${Date.now()}@example.com`;

    await setRecipientEmail(page, 0, correctedEmail);
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    fault.down['envelope.recipient.set'] = false;
    await page.waitForTimeout(3_000);

    await openSendDialog(page);
    await expect(sendButton(page)).toBeEnabled({ timeout: 15_000 });
    await page.screenshot({ path: test.info().outputPath('send-after-email-change-failed.png'), fullPage: true });
    const dialogText = await page.getByRole('dialog').innerText();
    const emailOnScreen = await getRecipientEmailInputs(page).first().inputValue();

    await sendButton(page).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');
    await expect
      .poll(async () => (await searchMails(draft.signerEmails[0])).count + (await searchMails(correctedEmail)).count, {
        timeout: 90_000,
      })
      .toBeGreaterThan(0);

    const result = {
      dialogMentionsOldEmail: dialogText.includes(draft.signerEmails[0]),
      dialogMentionsNewEmail: dialogText.includes(correctedEmail),
      emailOnScreenBehindDialog: emailOnScreen,
      storedEmails: (await readRecipients(draft.envelopeId)).map((recipient) => recipient.email),
      mailsToOld: (await searchMails(draft.signerEmails[0])).count,
      mailsToCorrected: (await searchMails(correctedEmail)).count,
    };
    test.info().annotations.push({ type: 'N4', description: JSON.stringify(result) });
    console.log('N4:', JSON.stringify(result));

    // What the user saw at the moment of sending must be where the document went.
    expect(result.emailOnScreenBehindDialog).toBe(result.storedEmails[0]);
  });
});
