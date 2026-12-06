import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { FieldType } from '@prisma/client';
import type Konva from 'konva';

import { apiSeedDraftDocument, apiSeedPendingDocument } from '../fixtures/api-seeds';
import { apiSignin } from '../fixtures/authentication';

/**
 * The signature field's placeholder label is drawn in Caveat, a web font the browser
 * fetches on first use. At about 88 x 30 screen pixels the field fits "Signature" in
 * Caveat but not in the fallback font, so a layout measured before Caveat arrives
 * breaks the word and drops the "e". Delaying the font makes that first layout certain.
 */

const FONT_DELAY_MS = 3000;

// 11% x 2.7% of an A4 page is about 66 x 23 PDF units, 88 x 30 px at the default zoom.
// "Signature" at 18 units is about 59 wide in Caveat and 69 in Chromium's fallback.
const NARROW_SIGNATURE_FIELD = {
  type: FieldType.SIGNATURE,
  page: 1,
  positionX: 10,
  positionY: 10,
  width: 11,
  height: 2.7,
};

test.describe('field labels after the canvas font loads', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/fonts/caveat-variablefont_wght.ttf', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, FONT_DELAY_MS));

      await route.continue();
    });
  });

  test('the signing page shows the whole "Signature" label on one line', async ({ page, request }) => {
    const { distributeResult } = await apiSeedPendingDocument(request, {
      recipients: [{ email: 'label-font-signer@test.documenso.com', name: 'Label Signer' }],
      fieldsPerRecipient: [[NARROW_SIGNATURE_FIELD]],
    });

    await page.goto(`/sign/${distributeResult.recipients[0].token}`);

    await expectSignatureLabelOnOneLine(page);
  });

  test('the editor field page shows the whole "Signature" label on one line', async ({ page, request }) => {
    const { envelope, user, team } = await apiSeedDraftDocument(request, {
      recipients: [{ email: 'label-font-draft@test.documenso.com', name: 'Label Draft' }],
      fieldsPerRecipient: [[NARROW_SIGNATURE_FIELD]],
    });

    await apiSignin({
      page,
      email: user.email,
      redirectPath: `/t/${team.url}/documents/${envelope.id}/edit?step=addFields`,
    });

    await expectSignatureLabelOnOneLine(page);
  });
});

const expectSignatureLabelOnOneLine = async (page: Page) => {
  await expect(page.locator('.konva-container canvas').first()).toBeVisible({ timeout: 30_000 });

  // The check only means something once Caveat is in use, so wait for it to have loaded.
  await expect.poll(() => page.evaluate(() => document.fonts.check('16px Caveat')), { timeout: 20_000 }).toBe(true);

  await expect.poll(() => getSignatureLabelLines(page), { timeout: 10_000 }).toEqual([['Signature']]);
};

/**
 * The lines Konva laid out for each "Signature" text node on page 1 (`textArr`), which
 * is what is painted; `text()` still returns the full string when a line is dropped.
 */
const getSignatureLabelLines = async (page: Page) =>
  await page.evaluate(() => {
    const konva: typeof Konva = (window as unknown as { Konva: typeof Konva }).Konva;

    const stage = konva.stages.find((item) => item.attrs.id === 'page-1');

    return (stage?.find<Konva.Text>('Text') ?? [])
      .filter((node) => node.text() === 'Signature')
      .map((node) => node.textArr.map((line) => line.text));
  });
