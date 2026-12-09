import { prisma } from '@documenso/prisma';
import { seedUser } from '@documenso/prisma/seed/users';
import { test } from '@playwright/test';

import { apiSignin } from '../../fixtures/authentication';

const PDF = `${process.env.HOME}/SolidTen-sign-tools/test-runs/test-final/manual/msa-3page.pdf`;
const SHOTS = `${process.env.HOME}/SolidTen-sign-tools/test-runs/test-autosave/shots`;
const MAIL = 'http://127.0.0.1:18512';

/** A sender ticks "Enable signing order", then names the document, adds signers and fields, and sends. */
test('signing order then title, then send', async ({ page }) => {
  test.setTimeout(240_000);
  const stamp = Date.now();
  const { user, team } = await seedUser({ name: 'Morgan Sender', email: `manual-race-${stamp}@example.com` });
  await apiSignin({ page, email: user.email, redirectPath: `/t/${team.url}/documents` });
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  await page.locator('input[type=file]').first().setInputFiles(PDF);
  await page.waitForURL(/\/edit/, { timeout: 60_000 });
  const id = /documents\/([^/]+)\/edit/.exec(page.url())?.[1] ?? '';
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Add Signer' }).click();
  const emails = [`race-first-${stamp}@example.com`, `race-second-${stamp}@example.com`];
  for (let i = 0; i < 2; i++) {
    await page.getByTestId('signer-email-input').nth(i).fill(emails[i]);
    await page
      .locator('input[placeholder^="Recipient "]')
      .nth(i)
      .fill(`Signer ${i + 1}`);
  }
  await page.waitForTimeout(2500);
  await page.locator('#signingOrder').click();
  await page.waitForTimeout(300);
  await page.getByTestId('envelope-title-input').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Ordered Contract', { delay: 40 });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${SHOTS}/p1-repro-${process.env.ST_LABEL ?? 'x'}-ui-before-send.png` });
  await page.getByRole('button', { name: 'Add Fields' }).last().click();
  await page.locator('.konva-container canvas').first().waitFor();
  await page.waitForTimeout(1500);
  for (const email of emails) {
    await page.locator('button[role="combobox"]').first().click();
    await page.getByRole('option').filter({ hasText: email }).first().click();
    await page.getByRole('button', { name: 'Signature', exact: true }).click();
    const box = (await page.locator('.konva-container canvas').first().boundingBox())!;
    await page.mouse.click(box.x + 200, box.y + (email === emails[0] ? 900 : 960));
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
  }
  await page.getByRole('button', { name: 'Send Document' }).first().click();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForTimeout(10000);
  const meta = await prisma.envelope.findUniqueOrThrow({ where: { id }, include: { documentMeta: true } });
  console.log(
    'RACE stored signingOrder:',
    meta.documentMeta?.signingOrder,
    'status:',
    meta.status,
    'title:',
    meta.title,
  );
  for (const e of emails) {
    const r = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:"${e}"`)}`)).json();
    console.log(
      'RACE mails to',
      e,
      (r.messages ?? []).map((m: { Subject: string }) => m.Subject),
    );
  }
});
