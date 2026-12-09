import { expect, test } from '@playwright/test';

import { banner, openDraftInEditor, readStored, simulateOutage, typeTitle } from './retry-helpers';

// Probe: leaving the editor inside the app (no page unload) while a failed change waits for its retry.
test('in-app link away from the editor while a change is failing', async ({ page }) => {
  test.setTimeout(150_000);
  const draft = await openDraftInEditor(page);
  const outage = await simulateOutage(page);

  await typeTitle(page, 'Unsaved Then Left');
  await expect(banner(page)).toBeVisible({ timeout: 10_000 });

  const dialogs: string[] = [];
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.dismiss();
  });

  // The "Return to documents" link at the bottom of the editor sidebar.
  await page.getByRole('link', { name: /Return to documents/i }).click();
  await page.waitForURL((url) => !url.pathname.endsWith('/edit'), { timeout: 15_000 });
  await page.screenshot({ path: test.info().outputPath('after-leave.png') });
  console.log('PROBE url after leaving:', page.url(), 'dialogs:', JSON.stringify(dialogs));

  outage.down = false;
  await page.waitForTimeout(45_000);
  console.log('PROBE update requests:', outage.requests, 'stored title:', (await readStored(draft.envelopeId)).title);
});
