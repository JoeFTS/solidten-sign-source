import { expect, test } from '@playwright/test';

import { banner, openDraftInEditor, readStored, simulateOutage, typeTitle } from './retry-helpers';

// Probe: is the provider's beforeunload handler armed while a failed change waits for its retry?
test('beforeunload handler state while a change is failing', async ({ page }) => {
  test.setTimeout(120_000);
  const draft = await openDraftInEditor(page);
  await simulateOutage(page);

  await typeTitle(page, 'Unsaved Probe');
  await expect(banner(page)).toBeVisible({ timeout: 10_000 });

  const synthetic = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);

    return { defaultPrevented: event.defaultPrevented };
  });
  console.log('PROBE synthetic beforeunload while failing:', JSON.stringify(synthetic));

  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.dismiss();
  });

  await page.mouse.click(5, 300);
  await page.close({ runBeforeUnload: true });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  console.log('PROBE dialogs on close:', JSON.stringify(dialogs), 'page closed:', page.isClosed());
  console.log('PROBE stored title:', (await readStored(draft.envelopeId)).title);
});
