import { getFileServerSide } from '@documenso/lib/universal/upload/get-file.server';
import { prisma } from '@documenso/prisma';
import { createCanvas } from '@napi-rs/canvas';
import { expect, type Page, test } from '@playwright/test';
import { DocumentStatus, FieldType } from '@prisma/client';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

import {
  type ApiSeedResult,
  apiSeedDraftDocument,
  apiSeedPendingDocument,
  apiSeedTemplate,
} from '../fixtures/api-seeds';
import { apiSignin } from '../fixtures/authentication';
import {
  CONTRACT_PAGE_HEIGHT_PT,
  CONTRACT_PAGE_WIDTH_PT,
  createBlankLetterPdf,
  createFieldSizeContractPdf,
} from './fixtures/field-size-contract-pdf';

/**
 * Solid Ten Sign: the Smaller / Larger buttons in the floating field menu of the
 * version-2 editor, and the smaller default size of a newly placed field.
 */

test.describe.configure({ mode: 'parallel' });

const PAGE = { width: CONTRACT_PAGE_WIDTH_PT, height: CONTRACT_PAGE_HEIGHT_PT };

// A field seeded by its box in PDF points on the Letter contract page.
const seededField = (
  type: FieldType,
  xPt: number,
  yPt: number,
  widthPt: number,
  heightPt: number,
  fieldMeta?: Record<string, unknown>,
) => ({
  type,
  page: 1,
  positionX: (xPt / PAGE.width) * 100,
  positionY: (yPt / PAGE.height) * 100,
  width: (widthPt / PAGE.width) * 100,
  height: (heightPt / PAGE.height) * 100,
  fieldMeta,
});

const toPt = (field: { width: unknown; height: unknown }) => ({
  width: (Number(field.width) / 100) * PAGE.width,
  height: (Number(field.height) / 100) * PAGE.height,
});

test.beforeEach(async ({ page }) => {
  // The test code runs through tsx, whose output calls __name() inside page.evaluate callbacks.
  await page.addInitScript('window.__name = window.__name || ((f) => f);');
});

const seedEditor = async (
  page: Page,
  request: Parameters<typeof apiSeedDraftDocument>[0],
  fields: ReturnType<typeof seededField>[],
) => {
  const { bytes } = await createFieldSizeContractPdf();

  const seeded = await apiSeedDraftDocument(request, {
    pdfFile: { name: 'services-agreement.pdf', data: bytes },
    recipients: [
      {
        email: `field-size-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.documenso.com`,
        name: 'Field Size Signer',
      },
    ],
    fieldsPerRecipient: fields.length > 0 ? [fields] : undefined,
  });

  await openFieldsStep(page, seeded);

  return seeded;
};

const openFieldsStep = async (page: Page, { user, team, envelope }: ApiSeedResult) => {
  await apiSignin({
    page,
    email: user.email,
    redirectPath: `/t/${team.url}/documents/${envelope.id}/edit?step=addFields`,
  });

  await expect(page.locator('.konva-container canvas').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_000);
};

const getCanvasScale = async (page: Page) => {
  const box = await page.locator('.konva-container canvas').first().boundingBox();

  if (!box) {
    throw new Error('No canvas');
  }

  return { box, scale: box.width / PAGE.width };
};

const clickFieldAt = async (page: Page, xPt: number, yPt: number, modifiers?: Array<'Shift'>) => {
  const { scale } = await getCanvasScale(page);

  // Konva treats a second click within its 400 ms double-click window as part of a double click.
  await page.waitForTimeout(500);

  await page
    .locator('.konva-container canvas')
    .first()
    .click({ position: { x: xPt * scale, y: yPt * scale }, modifiers, force: true });

  await page.waitForTimeout(300);
};

const getStoredFields = async (envelopeId: string) =>
  await prisma.field.findMany({ where: { envelopeId }, orderBy: { id: 'asc' } });

const getStoredFontSize = (field: { fieldMeta: unknown }) =>
  (field.fieldMeta as { fontSize?: number } | null)?.fontSize;

test.describe('Smaller / Larger buttons', () => {
  test('one press steps the stored font size; a signature box scales; the panel and a reload show it', async ({
    page,
    request,
  }) => {
    const { envelope } = await seedEditor(page, request, [
      seededField(FieldType.SIGNATURE, 100, 400, 60, 16, { type: 'signature', fontSize: 14 }),
    ]);

    await clickFieldAt(page, 130, 408);

    const larger = page.getByRole('button', { name: 'Larger' });
    const smaller = page.getByRole('button', { name: 'Smaller' });

    await expect(smaller).toBeVisible();
    await expect(page.getByTestId('field-form-fontSize')).toHaveValue('14');

    await larger.click();
    await larger.click();

    await expect(page.getByTestId('field-form-fontSize')).toHaveValue('16');

    await expect
      .poll(async () => getStoredFontSize((await getStoredFields(envelope.id))[0]), { timeout: 15_000 })
      .toBe(16);

    const [stored] = await getStoredFields(envelope.id);

    expect(toPt(stored).width).toBeCloseTo((60 * 16) / 14, 2);
    expect(toPt(stored).height).toBeCloseTo((16 * 16) / 14, 2);
    expect(Number(stored.positionX)).toBeCloseTo((100 / PAGE.width) * 100, 4);
    expect(Number(stored.positionY)).toBeCloseTo((400 / PAGE.height) * 100, 4);

    // A later edit in the side panel must not write the old size back.
    await page.getByTestId('field-form-fontSize').fill('17');
    await expect
      .poll(async () => getStoredFontSize((await getStoredFields(envelope.id))[0]), { timeout: 15_000 })
      .toBe(17);

    await page.reload();
    await expect(page.locator('.konva-container canvas').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_000);

    await clickFieldAt(page, 130, 408);
    await expect(page.getByTestId('field-form-fontSize')).toHaveValue('17');
  });

  test('a text box grows to fit one line on Larger and keeps its size on Smaller', async ({ page, request }) => {
    const { envelope } = await seedEditor(page, request, [
      seededField(FieldType.TEXT, 100, 400, 58, 14, { type: 'text', fontSize: 12 }),
    ]);

    await clickFieldAt(page, 129, 407);

    for (let press = 0; press < 3; press++) {
      await page.getByRole('button', { name: 'Larger' }).click();
    }

    await expect
      .poll(async () => getStoredFontSize((await getStoredFields(envelope.id))[0]), { timeout: 15_000 })
      .toBe(15);

    const [grown] = await getStoredFields(envelope.id);

    expect(toPt(grown).height).toBeCloseTo(16, 2);
    expect(toPt(grown).width).toBeCloseTo(58, 2);

    for (let press = 0; press < 6; press++) {
      await page.getByRole('button', { name: 'Smaller' }).click();
    }

    await expect
      .poll(async () => getStoredFontSize((await getStoredFields(envelope.id))[0]), { timeout: 15_000 })
      .toBe(9);

    expect(toPt((await getStoredFields(envelope.id))[0]).height).toBeCloseTo(16, 2);
  });

  test('limits: 96 and 8, the page edge, and types without a text size disable the button', async ({
    page,
    request,
  }) => {
    const { envelope } = await seedEditor(page, request, [
      seededField(FieldType.TEXT, 100, 100, 300, 120, { type: 'text', fontSize: 96 }),
      seededField(FieldType.NAME, 100, 300, 58, 14, { type: 'name', fontSize: 8 }),
      seededField(FieldType.CHECKBOX, 100, 400, 70, 23),
      seededField(FieldType.SIGNATURE, PAGE.width - 60, 500, 60, 16, { type: 'signature', fontSize: 14 }),
    ]);

    const larger = page.getByRole('button', { name: 'Larger' });
    const smaller = page.getByRole('button', { name: 'Smaller' });

    await clickFieldAt(page, 150, 150);
    await expect(larger).toBeDisabled();
    await expect(smaller).toBeEnabled();

    await clickFieldAt(page, 129, 307);
    await expect(smaller).toBeDisabled();
    await expect(larger).toBeEnabled();

    await clickFieldAt(page, 110, 411);
    await expect(smaller).toBeDisabled();
    await expect(larger).toBeDisabled();

    await clickFieldAt(page, PAGE.width - 30, 508);
    await expect(larger).toBeDisabled();
    await expect(smaller).toBeEnabled();

    // Nothing above changed a stored value.
    await page.waitForTimeout(2_000);

    const stored = await getStoredFields(envelope.id);

    expect(stored.map(getStoredFontSize)).toEqual([96, 8, 12, 14]);
  });

  test('a multi-selection steps every field that can change, in one press', async ({ page, request }) => {
    const { envelope } = await seedEditor(page, request, [
      seededField(FieldType.TEXT, 100, 300, 58, 14, { type: 'text', fontSize: 12 }),
      seededField(FieldType.DATE, 100, 340, 58, 14, { type: 'date', fontSize: 18 }),
      seededField(FieldType.CHECKBOX, 100, 380, 70, 23),
    ]);

    await clickFieldAt(page, 129, 307);
    await clickFieldAt(page, 129, 347, ['Shift']);
    await clickFieldAt(page, 110, 391, ['Shift']);

    await page.getByRole('button', { name: 'Larger' }).click();

    await expect
      .poll(async () => (await getStoredFields(envelope.id)).map(getStoredFontSize), { timeout: 15_000 })
      .toEqual([13, 19, 12]);
  });

  test('a template uses the same buttons', async ({ page, request }) => {
    const { bytes } = await createFieldSizeContractPdf();

    const seeded = await apiSeedTemplate(request, {
      pdfFile: { name: 'services-agreement.pdf', data: bytes },
      recipients: [{ email: `field-size-template-${Date.now()}@test.documenso.com`, name: 'Template Signer' }],
      fieldsPerRecipient: [[seededField(FieldType.SIGNATURE, 100, 400, 60, 16, { type: 'signature', fontSize: 14 })]],
    });

    await apiSignin({
      page,
      email: seeded.user.email,
      redirectPath: `/t/${seeded.team.url}/templates/${seeded.envelope.id}/edit?step=addFields`,
    });

    await expect(page.locator('.konva-container canvas').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_000);

    await clickFieldAt(page, 130, 408);
    await page.getByRole('button', { name: 'Smaller' }).click();

    await expect
      .poll(async () => getStoredFontSize((await getStoredFields(seeded.envelope.id))[0]), { timeout: 15_000 })
      .toBe(13);
  });
});

test.describe('default size of a new field', () => {
  test('a field placed with a click gets the new size in points; a stored field keeps its size', async ({
    page,
    request,
  }) => {
    const { lines } = await createFieldSizeContractPdf();
    const signatureLine = lines[0]['Signature:'];
    const dateLine = lines[0]['Date:'];

    // Upstream's old default at a 1440 px window, stored before this change.
    const { envelope } = await seedEditor(page, request, [
      seededField(FieldType.SIGNATURE, 360, 300, 70.3, 23.4, { type: 'signature', fontSize: 18 }),
    ]);

    const [before] = await getStoredFields(envelope.id);
    const { scale } = await getCanvasScale(page);
    const canvas = page.locator('.konva-container canvas').first();

    await page.getByRole('button', { name: 'Signature', exact: true }).click();
    await canvas.click({
      position: { x: (signatureLine.lineX + 40) * scale, y: (signatureLine.baselineY - 3) * scale },
    });
    await page.waitForTimeout(500);

    await page.getByRole('button', { name: 'Date', exact: true }).click();
    await canvas.click({ position: { x: (dateLine.lineX + 40) * scale, y: (dateLine.baselineY - 3) * scale } });

    await expect.poll(async () => (await getStoredFields(envelope.id)).length, { timeout: 15_000 }).toBe(3);

    // Move the old field so the editor saves it; its size must not change.
    await clickFieldAt(page, 395, 311);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(2_000);

    const [old, signature, date] = await getStoredFields(envelope.id);

    expect(Number(old.width)).toBe(Number(before.width));
    expect(Number(old.height)).toBe(Number(before.height));
    expect(getStoredFontSize(old)).toBe(18);

    expect(toPt(signature).width).toBeCloseTo(72, 1);
    expect(toPt(signature).height).toBeCloseTo(15, 1);
    expect(getStoredFontSize(signature)).toBe(14);

    expect(toPt(date).width).toBeCloseTo(72, 1);
    expect(toPt(date).height).toBeCloseTo(13, 1);
    expect(getStoredFontSize(date)).toBe(12);

    // Placed on its line, a new box stays clear of the text of the neighbouring lines: it
    // starts below the line above's baseline and ends above the cap height (0.66 em of
    // 11 pt Times) of the line below.
    const topPt = (field: typeof signature) => (Number(field.positionY) / 100) * PAGE.height;
    const bottomPt = (field: typeof signature) => topPt(field) + toPt(field).height;

    expect(topPt(signature)).toBeGreaterThan(lines[0]['Company:'].baselineY);
    expect(bottomPt(signature)).toBeLessThan(dateLine.baselineY - 11 * 0.66);
    expect(topPt(date)).toBeGreaterThan(signatureLine.baselineY);
  });

  test('the size does not depend on the window width', async ({ page, request }) => {
    await page.setViewportSize({ width: 1280, height: 900 });

    const { envelope } = await seedEditor(page, request, []);
    const { scale } = await getCanvasScale(page);

    await page.getByRole('button', { name: 'Text', exact: true }).click();
    await page
      .locator('.konva-container canvas')
      .first()
      .click({ position: { x: 300 * scale, y: 700 * scale } });

    await expect.poll(async () => (await getStoredFields(envelope.id)).length, { timeout: 15_000 }).toBe(1);

    const [text] = await getStoredFields(envelope.id);

    expect(toPt(text).width).toBeCloseTo(72, 1);
    expect(toPt(text).height).toBeCloseTo(13, 1);

    // A signer's text may be wider than the narrow box: it runs on rather than being cut,
    // and an edit in the side panel (which has no overflow setting) keeps that.
    await page.getByTestId('field-form-fontSize').fill('11');
    await expect
      .poll(async () => getStoredFontSize((await getStoredFields(envelope.id))[0]), { timeout: 15_000 })
      .toBe(11);

    expect(((await getStoredFields(envelope.id))[0].fieldMeta as { overflow?: string }).overflow).toBe('auto');
  });
});

test.describe('chosen size at signing and in the sealed PDF', () => {
  test('a typed signature and text at the chosen sizes reach the signing page and the sealed PDF', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000);

    const bytes = await createBlankLetterPdf();

    const fields = [
      seededField(FieldType.SIGNATURE, 80, 200, 60, 16, { type: 'signature', fontSize: 14 }),
      seededField(FieldType.SIGNATURE, 300, 200, 120, 32, { type: 'signature', fontSize: 28 }),
      seededField(FieldType.TEXT, 80, 400, 120, 14, { type: 'text', fontSize: 10 }),
      seededField(FieldType.TEXT, 300, 400, 200, 28, { type: 'text', fontSize: 24 }),
    ];

    const { envelope, distributeResult } = await apiSeedPendingDocument(request, {
      pdfFile: { name: 'services-agreement.pdf', data: bytes },
      recipients: [{ email: `field-size-sign-${Date.now()}@test.documenso.com`, name: 'Sam Rivera' }],
      fieldsPerRecipient: [fields],
    });

    const storedFields = await getStoredFields(envelope.id);

    const context = await browser.newContext({ viewport: { width: 1280, height: 1100 } });
    await context.addInitScript('window.__name = window.__name || ((f) => f);');

    const page = await context.newPage();

    await page.goto(`/sign/${distributeResult.recipients[0].token}`);
    await page.locator('.konva-container canvas').first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2_000);

    // The signing page draws each label at the stored size.
    const drawnFontSizes = await page.evaluate(
      (ids) => {
        // biome-ignore lint/suspicious/noExplicitAny: Konva on the page.
        const stage = (window as any).Konva.stages.find((candidate: any) => candidate.attrs.id === 'page-1');

        return ids.map((id) => stage?.findOne(`#${id}-text`)?.fontSize() ?? null);
      },
      storedFields.map((field) => field.id),
    );

    expect(drawnFontSizes).toEqual([14, 28, 10, 24]);

    await page.getByTestId('signature-pad-dialog-button').click();
    await page.getByRole('tab', { name: 'Type' }).click();
    await page.getByTestId('signature-pad-type-input').fill('Sam Rivera');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.waitForTimeout(600);

    const { box, scale } = await getCanvasScale(page);

    for (const field of storedFields) {
      const xPt = ((Number(field.positionX) + Number(field.width) / 2) / 100) * PAGE.width;
      const yPt = ((Number(field.positionY) + Number(field.height) / 2) / 100) * PAGE.height;

      await page.mouse.click(box.x + xPt * scale, box.y + yPt * scale);
      await page.waitForTimeout(700);

      if (field.type === FieldType.TEXT) {
        const dialog = page.getByRole('dialog').first();

        await dialog.getByRole('textbox').first().fill('HELLO');
        await dialog
          .getByRole('button', { name: /^(Enter|Save|Sign)$/ })
          .first()
          .click();
        await page.waitForTimeout(700);
      }
    }

    await expect(page.getByText('0 Fields Remaining').first()).toBeVisible();

    await page.screenshot({ path: test.info().outputPath('signing-page.png') });

    await page.getByRole('button', { name: 'Complete' }).first().click();
    await page.getByRole('dialog').first().getByRole('button', { name: 'Sign', exact: true }).click();
    await page.waitForURL(/\/complete/, { timeout: 60_000 });

    await expect
      .poll(async () => (await prisma.envelope.findUniqueOrThrow({ where: { id: envelope.id } })).status, {
        timeout: 60_000,
      })
      .toBe(DocumentStatus.COMPLETED);

    const sealedItem = await prisma.envelopeItem.findFirstOrThrow({
      where: { envelopeId: envelope.id },
      include: { documentData: true },
    });

    const inkHeights = await measureInkHeightsPt(await getFileServerSide(sealedItem.documentData), storedFields);

    // Same text in each pair, drawn at twice the size, so about twice the ink height.
    expect(inkHeights[1] / inkHeights[0]).toBeGreaterThan(1.7);
    expect(inkHeights[1] / inkHeights[0]).toBeLessThan(2.3);

    // "HELLO" is capitals only: its ink is the cap height, about 0.7 of the font size.
    expect(inkHeights[2]).toBeGreaterThan(10 * 0.6);
    expect(inkHeights[2]).toBeLessThan(10 * 0.85);
    expect(inkHeights[3]).toBeGreaterThan(24 * 0.6);
    expect(inkHeights[3]).toBeLessThan(24 * 0.85);

    await context.close();
  });
});

/**
 * Renders page 1 and returns, per field, the height in points of the dark pixels
 * inside the field's box widened by 50% each way (overflowing text is still counted).
 */
const measureInkHeightsPt = async (
  pdfBytes: Uint8Array,
  fields: Array<{ positionX: unknown; positionY: unknown; width: unknown; height: unknown }>,
) => {
  const pdf = await pdfjsLib.getDocument({ data: pdfBytes.slice() }).promise;
  const pdfPage = await pdf.getPage(1);

  const renderScale = 4;
  const viewport = pdfPage.getViewport({ scale: renderScale });

  const canvas = createCanvas(viewport.width, viewport.height);
  const canvasContext = canvas.getContext('2d');

  await pdfPage.render({
    // @ts-expect-error @napi-rs/canvas satisfies runtime requirements for pdfjs
    canvas,
    // @ts-expect-error @napi-rs/canvas satisfies runtime requirements for pdfjs
    canvasContext,
    viewport,
  }).promise;

  return fields.map((field) => {
    const x = (Number(field.positionX) / 100) * viewport.width;
    const y = (Number(field.positionY) / 100) * viewport.height;
    const width = (Number(field.width) / 100) * viewport.width;
    const height = (Number(field.height) / 100) * viewport.height;

    const left = Math.max(0, Math.floor(x - width / 2));
    const top = Math.max(0, Math.floor(y - height / 2));
    const regionWidth = Math.min(viewport.width - left, Math.ceil(width * 2));
    const regionHeight = Math.min(viewport.height - top, Math.ceil(height * 2));

    const { data } = canvasContext.getImageData(left, top, regionWidth, regionHeight);

    let minRow = Number.POSITIVE_INFINITY;
    let maxRow = Number.NEGATIVE_INFINITY;

    for (let row = 0; row < regionHeight; row++) {
      for (let column = 0; column < regionWidth; column++) {
        const offset = (row * regionWidth + column) * 4;

        if (data[offset] < 128 && data[offset + 1] < 128 && data[offset + 2] < 128) {
          minRow = Math.min(minRow, row);
          maxRow = Math.max(maxRow, row);
        }
      }
    }

    return Number.isFinite(minRow) ? (maxRow - minRow + 1) / renderScale : 0;
  });
};
