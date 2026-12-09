import { expect, test } from '@playwright/test';
import { DocumentSigningOrder } from '@prisma/client';

import { clickEnvelopeEditorStep, setRecipientName } from '../fixtures/envelope-editor';
import { expectToastTextToBeVisible } from '../fixtures/generic';
import {
  banner,
  CONFIDENTIAL,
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
 * Solid Ten Sign: a failed editor autosave (title, settings dialog) is kept and retried after
 * 5, 10, 20, then every 30 s (plus the 1 s autosave delay), the "Sync failed" banner stays until it is
 * stored, and the settings dialog reports the failure (9ec93e609).
 *
 * The outage is simulated in the browser: every envelope.update request fails with a 500 while
 * `outage.down` is true. A tRPC batch that carries envelope.update fails as a whole, as it would
 * if the server were unreachable.
 */

test.describe('a failed editor autosave is retried', () => {
  test.setTimeout(180_000);

  test('a failed title save is stored without another user action; the banner goes only after that', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await typeTitle(page, 'Retried Title');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    outage.down = false;
    const recoveredAt = Date.now();

    // While the title is not stored the banner must stay.
    let bannerGoneWhileUnsaved = false;
    await expect
      .poll(
        async () => {
          const isBannerShown = (await banner(page).count()) > 0;
          const stored = await readStored(draft.envelopeId);

          if (stored.title !== 'Retried Title' && !isBannerShown) {
            bannerGoneWhileUnsaved = true;
          }

          return stored.title;
        },
        { timeout: RETRY_WINDOW_MS, intervals: [500] },
      )
      .toBe('Retried Title');

    test.info().annotations.push({ type: 'stored after', description: `${Date.now() - recoveredAt} ms` });

    expect(bannerGoneWhileUnsaved, 'banner must stay while the title is unsaved').toBe(false);
    await expect(banner(page)).toBeHidden({ timeout: 5_000 });
    expect(outage.failed).toBe(1);
  });

  test('settings dialog with the update failing: stays open, error toast, nothing stored; stored on recovery', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await openSettings(page);
    await chooseConfidentialAndRequireAccount(page);
    await page.getByRole('button', { name: 'Update' }).click();

    await expect(
      page
        .getByRole('status')
        .filter({ hasText: /error|failed/i })
        .first(),
    ).toBeVisible({
      timeout: 10_000,
    });
    await page.screenshot({ path: test.info().outputPath('settings-failed.png') });
    await expect(page.getByText('Envelope updated')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Document Settings' })).toBeVisible();
    expect(await readStored(draft.envelopeId)).toMatchObject({ linkOnly: false, accessAuth: [] });

    await closeSettings(page);
    await expect(banner(page)).toBeVisible();

    outage.down = false;

    await expect
      .poll(async () => await readStored(draft.envelopeId), { timeout: RETRY_WINDOW_MS, intervals: [1000] })
      .toMatchObject({ linkOnly: true, accessAuth: ['ACCOUNT'] });
    await expect(banner(page)).toBeHidden({ timeout: 5_000 });

    await openSettings(page);
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.getByRole('checkbox', { name: CONFIDENTIAL })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: 'Security' }).click();
    await expect(page.getByTestId('documentAccessSelectValue')).toContainText('Require account');
  });

  test('banner stays after a successful recipient save while the title is still unsaved', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await typeTitle(page, 'Unsaved Title');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    await setRecipientName(page, 0, 'Renamed Signer');
    await expect
      .poll(async () => (await readStored(draft.envelopeId)).recipientNames[0], { timeout: 10_000 })
      .toBe('Renamed Signer');
    await page.waitForTimeout(1000);

    await expect(banner(page), 'a recipient save must not clear the banner of a failed title').toBeVisible();
    expect((await readStored(draft.envelopeId)).title).toBe('Retry Original');

    outage.down = false;
    await expect
      .poll(async () => (await readStored(draft.envelopeId)).title, { timeout: RETRY_WINDOW_MS })
      .toBe('Unsaved Title');
    await expect(banner(page)).toBeHidden({ timeout: 5_000 });
  });

  test('newer change wins: title B typed during a failing retry of title A; other failed fields kept', async ({
    page,
  }) => {
    const draft = await openDraftInEditor(page);
    // Each update is held 2 s on the wire, so the user can type while a retry is in flight.
    const outage = await simulateOutage(page, { holdMs: 2000 });

    await typeTitle(page, 'Title A');
    await page.locator('#signingOrder').click();
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    // Wait for the first retry to leave, then type B while it is held (it will fail).
    const requestsBefore = outage.requests;
    await expect.poll(() => outage.requests, { timeout: 15_000, intervals: [100] }).toBeGreaterThan(requestsBefore);
    await typeTitle(page, 'Title B');
    outage.down = false;

    await expect
      .poll(async () => await readStored(draft.envelopeId), { timeout: RETRY_WINDOW_MS })
      .toMatchObject({ title: 'Title B', signingOrder: DocumentSigningOrder.SEQUENTIAL });

    // No later retry may bring A back.
    await page.waitForTimeout(12_000);
    expect((await readStored(draft.envelopeId)).title).toBe('Title B');
    await expect(page.getByTestId('envelope-title-input')).toHaveValue('Title B');
    await expect(banner(page)).toBeHidden();
  });

  test('no retry storm: 2 minutes down gives a handful of requests and one "Save failed" toast', async ({ page }) => {
    test.setTimeout(240_000);

    await page.addInitScript(() => {
      const w = window as unknown as { __saveFailedToasts: number };
      w.__saveFailedToasts = 0;

      new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of Array.from(mutation.addedNodes)) {
            if (node instanceof HTMLElement && node.tagName === 'LI' && node.textContent?.includes('Save failed')) {
              w.__saveFailedToasts++;
            }
          }
        }
      }).observe(document, { childList: true, subtree: true });
    });

    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await typeTitle(page, 'Storm Title');
    await page.waitForTimeout(120_000);

    const toasts = await page.evaluate(() => (window as unknown as { __saveFailedToasts: number }).__saveFailedToasts);
    test.info().annotations.push({ type: 'requests in 2 min', description: String(outage.requests) });
    test.info().annotations.push({ type: 'Save failed toasts', description: String(toasts) });

    expect(outage.requests).toBeGreaterThanOrEqual(4);
    expect(outage.requests).toBeLessThanOrEqual(9);
    expect(toasts).toBe(1);
    await expect(banner(page)).toBeVisible();

    outage.down = false;
    await expect.poll(async () => (await readStored(draft.envelopeId)).title, { timeout: 40_000 }).toBe('Storm Title');
  });

  test('closing the tab with a failed unsaved change asks first', async ({ page }) => {
    await openDraftInEditor(page);
    await simulateOutage(page);

    await typeTitle(page, 'Unsaved On Close');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    const dialogs: string[] = [];
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.type());
      await dialog.dismiss();
    });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => dialogs, { timeout: 5_000 }).toEqual(['beforeunload']);
  });

  test('closing the tab with everything saved does not ask', async ({ page }) => {
    const draft = await openDraftInEditor(page);

    await typeTitle(page, 'Saved Before Close');
    await expect
      .poll(async () => (await readStored(draft.envelopeId)).title, { timeout: 10_000 })
      .toBe('Saved Before Close');

    const dialogs: string[] = [];
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.type());
      await dialog.dismiss();
    });
    await page.close({ runBeforeUnload: true });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(dialogs).toEqual([]);
    expect(page.isClosed()).toBe(true);
  });

  test('a step change sends the failed change at once, without waiting for the retry', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await typeTitle(page, 'Sent On Step Change');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    outage.down = false;

    const failedRequests = outage.requests;
    await clickEnvelopeEditorStep(page, 'addFields');

    // The first timed retry leaves ~6 s after the failure; the step change must not wait for it.
    await expect
      .poll(async () => (await readStored(draft.envelopeId)).title, { timeout: 3_000, intervals: [250] })
      .toBe('Sent On Step Change');
    expect(outage.requests).toBe(failedRequests + 1);
    await expect(banner(page)).toBeHidden();
  });

  test('template editor: a failed title save is retried', async ({ page }) => {
    const draft = await openDraftInEditor(page, 'template');
    const outage = await simulateOutage(page);

    await typeTitle(page, 'Retried Template');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    outage.down = false;

    await expect
      .poll(async () => (await readStored(draft.envelopeId)).title, { timeout: RETRY_WINDOW_MS })
      .toBe('Retried Template');
    await expect(banner(page)).toBeHidden({ timeout: 5_000 });
  });
});

test.describe('sending while a change is unsaved', () => {
  test.setTimeout(180_000);
  test.skip(!MAIL_SINK_URL, 'needs E2E_MAIL_SINK_URL');

  test('Send after recovery: the email uses the new title', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await typeTitle(page, 'Recovered Title');
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    outage.down = false;
    await expect(banner(page)).toBeHidden({ timeout: RETRY_WINDOW_MS });

    await page.locator('button[title="Send Envelope"]').click();
    await expect(page.getByRole('heading', { name: 'Send Document' })).toBeVisible();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expectToastTextToBeVisible(page, 'Envelope distributed');

    await expect
      .poll(async () => (await searchMails(draft.signerEmails[0])).subjects.join(' | '), { timeout: 90_000 })
      .toContain('Recovered Title');
  });

  // Open finding R1 (test-retry): the Send dialog does not block yet. Remove test.fail when fixed.
  test.fail('Send while the access rule and Confidential are unsaved: the send must be blocked', async ({ page }) => {
    const draft = await openDraftInEditor(page);
    const outage = await simulateOutage(page);

    await typeTitle(page, 'Protected Title');
    await openSettings(page);
    await chooseConfidentialAndRequireAccount(page);
    await page.getByRole('button', { name: 'Update' }).click();
    await page.waitForTimeout(1500);
    await closeSettings(page);
    await expect(banner(page)).toBeVisible();

    await page.locator('button[title="Send Envelope"]').click();
    await expect(page.getByRole('heading', { name: 'Send Document' })).toBeVisible();
    // Let the dialog's resync (flush + reload) finish.
    await page.waitForTimeout(3000);
    await page.screenshot({ path: test.info().outputPath('send-dialog-while-failing.png') });

    const sendButton = page.getByRole('button', { name: 'Send', exact: true });
    const isSendEnabled = (await sendButton.count()) > 0 && (await sendButton.isEnabled());
    test.info().annotations.push({ type: 'Send enabled while failing', description: String(isSendEnabled) });

    if (isSendEnabled) {
      await sendButton.click();
      await page.waitForTimeout(3000);
    }

    const atSend = await readStored(draft.envelopeId);
    test.info().annotations.push({ type: 'stored at send', description: JSON.stringify(atSend) });

    outage.down = false;
    await page.waitForTimeout(RETRY_WINDOW_MS);
    const afterRecovery = await readStored(draft.envelopeId);
    const mails = await searchMails(draft.signerEmails[0]);
    test.info().annotations.push({ type: 'stored after recovery', description: JSON.stringify(afterRecovery) });
    test.info().annotations.push({ type: 'first signer mails', description: JSON.stringify(mails) });

    expect(atSend.status, 'a document with unsaved protection settings must not be sent').toBe('DRAFT');
  });
});
