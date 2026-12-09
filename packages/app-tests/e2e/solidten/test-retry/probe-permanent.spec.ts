import { prisma } from '@documenso/prisma';
import { test } from '@playwright/test';

import { banner, openDraftInEditor, readStored, typeTitle } from './retry-helpers';

// Probe: a save the server will never accept (the document was sent from another tab meanwhile).
test('save rejected for good: how often is it retried, and what does the editor show', async ({ page }) => {
  test.setTimeout(150_000);
  const draft = await openDraftInEditor(page);

  const updates: number[] = [];
  page.on('request', (request) => {
    if (request.url().includes('envelope.update')) {
      updates.push(Date.now());
    }
  });
  const statuses: number[] = [];
  page.on('response', (response) => {
    if (response.url().includes('envelope.update')) {
      statuses.push(response.status());
    }
  });

  await prisma.envelope.update({ where: { id: draft.envelopeId }, data: { status: 'COMPLETED' } });

  const startedAt = Date.now();
  await typeTitle(page, 'Rejected Forever');
  await page.waitForTimeout(3000);
  console.log('PROBE banner after 3 s:', await banner(page).count());
  await page.waitForTimeout(75_000);

  console.log(
    'PROBE update requests at s:',
    JSON.stringify(updates.map((at) => Math.round((at - startedAt) / 1000))),
    'statuses:',
    JSON.stringify(statuses),
    'banner:',
    await banner(page).count(),
    'stored:',
    JSON.stringify(await readStored(draft.envelopeId)),
  );
});
