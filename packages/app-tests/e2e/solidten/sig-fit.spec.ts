import { createRequire } from 'node:module';
import path from 'node:path';

import { SOLIDTEN_SIGNATURE_IMAGE_HEIGHT_SCALE } from '@documenso/lib/constants/solidten-field-defaults';
import { getFileServerSide } from '@documenso/lib/universal/upload/get-file.server';
import { prisma } from '@documenso/prisma';
import { createCanvas } from '@napi-rs/canvas';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { DocumentStatus, FieldType } from '@prisma/client';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

import { type ApiSeedResult, apiSeedDraftDocument, apiSeedPendingDocument } from '../fixtures/api-seeds';
import { apiSignin } from '../fixtures/authentication';
import {
  CONTRACT_PAGE_HEIGHT_PT,
  CONTRACT_PAGE_WIDTH_PT,
  createBlankLetterPdf,
} from './fixtures/field-size-contract-pdf';
import { drawOnPad, SIG_SIZE_DRAWN_SIGNATURE } from './fixtures/sig-size-strokes';

/**
 * Solid Ten Sign: box fit. A signature field placed in the editor carries
 * `fieldMeta.stSignatureFit = 'box'`. In such a field a drawn signature's trimmed ink and a
 * typed signature are fitted inside the box the sender placed, on the signing page and in the
 * sealed PDF, so the signature never covers the line above. A field without the marker (placed
 * before this change) keeps the final38 layout, which `sig-size.spec.ts` covers.
 */

test.describe.configure({ mode: 'parallel' });

const PAGE = { width: CONTRACT_PAGE_WIDTH_PT, height: CONTRACT_PAGE_HEIGHT_PT };
const STANDARD_FONTS = `${path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))}/standard_fonts/`;

type BoxPt = { x: number; y: number; width: number; height: number };

type SignatureInput = { typed: string } | { drawn: true };

type SeededBox = BoxPt & { boxFit: boolean };

const signatureField = (box: SeededBox) => ({
  type: FieldType.SIGNATURE,
  page: 1,
  positionX: (box.x / PAGE.width) * 100,
  positionY: (box.y / PAGE.height) * 100,
  width: (box.width / PAGE.width) * 100,
  height: (box.height / PAGE.height) * 100,
  fieldMeta: box.boxFit
    ? { type: 'signature', fontSize: 14, overflow: 'auto', stSignatureFit: 'box' }
    : { type: 'signature', fontSize: 14 },
});

const getStoredFields = async (envelopeId: string) =>
  await prisma.field.findMany({ where: { envelopeId }, orderBy: { id: 'asc' } });

const getStoredFit = (field: { fieldMeta: unknown }) =>
  (field.fieldMeta as { stSignatureFit?: string } | null)?.stSignatureFit;

const signAndSeal = async ({
  browser,
  request,
  boxes,
  signature,
}: {
  browser: Browser;
  request: Parameters<typeof apiSeedPendingDocument>[0];
  boxes: SeededBox[];
  signature: SignatureInput;
}) => {
  const { envelope, distributeResult } = await apiSeedPendingDocument(request, {
    pdfFile: { name: 'sig-fit.pdf', data: await createBlankLetterPdf() },
    recipients: [
      {
        email: `sig-fit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.documenso.com`,
        name: 'Sam Rivera',
      },
    ],
    fieldsPerRecipient: [boxes.map(signatureField)],
  });

  const fields = await getStoredFields(envelope.id);

  // The API and the database keep the marker exactly where it was seeded.
  expect(fields.map(getStoredFit)).toEqual(boxes.map((box) => (box.boxFit ? 'box' : undefined)));

  const context = await browser.newContext({ viewport: { width: 1280, height: 1100 } });
  await context.addInitScript('window.__name = window.__name || ((f) => f);');
  const page = await context.newPage();

  await page.goto(`/sign/${distributeResult.recipients[0].token}`);
  await page.locator('.konva-container canvas').first().waitFor({ timeout: 30_000 });
  await expect(page.getByTestId('signature-pad-dialog-button')).toBeEnabled();

  await page.getByTestId('signature-pad-dialog-button').click();

  if ('typed' in signature) {
    await page.getByRole('tab', { name: 'Type' }).click();
    await page.getByTestId('signature-pad-type-input').fill(signature.typed);
  } else {
    await page.getByRole('tab', { name: 'Draw' }).click();
    await drawOnPad(page, page.getByTestId('signature-pad-draw'), SIG_SIZE_DRAWN_SIGNATURE);
  }

  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  const canvasBox = await page.locator('.konva-container canvas').first().boundingBox();

  if (!canvasBox) {
    throw new Error('No canvas');
  }

  const scale = canvasBox.width / PAGE.width;

  for (const [index, box] of boxes.entries()) {
    await page.mouse.click(
      canvasBox.x + (box.x + box.width / 2) * scale,
      canvasBox.y + (box.y + box.height / 2) * scale,
    );
    await expect(page.getByText(new RegExp(`^${boxes.length - index - 1} Fields? Remaining$`)).first()).toBeVisible();
  }

  // Where the signing page draws each signature (image or typed text), in points.
  const signingPage = await page.evaluate(
    ({ ids, pageWidthPt }) => {
      // biome-ignore lint/suspicious/noExplicitAny: Konva on the page.
      const stage = (window as any).Konva.stages.find((candidate: any) => candidate.attrs.id === 'page-1');
      const toPt = pageWidthPt / stage.width();

      return ids.map((id) => {
        const group = stage.findOne(`#${id}`);
        const node = group?.findOne('Image') ?? group?.findOne('.field-text');
        const rect = node?.getClientRect({ skipStroke: true });

        if (!rect) {
          return null;
        }

        return {
          left: rect.x * toPt,
          top: rect.y * toPt,
          right: (rect.x + rect.width) * toPt,
          bottom: (rect.y + rect.height) * toPt,
          fontSize: typeof node.fontSize === 'function' ? Number(node.fontSize()) : null,
        };
      });
    },
    { ids: fields.map((field) => field.id), pageWidthPt: PAGE.width },
  );

  await page.getByRole('button', { name: 'Complete' }).first().click();
  await page.getByRole('dialog').first().getByRole('button', { name: 'Sign', exact: true }).click();
  await page.waitForURL(/\/complete/, { timeout: 60_000 });
  await context.close();

  await expect
    .poll(async () => (await prisma.envelope.findUniqueOrThrow({ where: { id: envelope.id } })).status, {
      timeout: 60_000,
    })
    .toBe(DocumentStatus.COMPLETED);

  // Signing does not drop the marker.
  expect((await getStoredFields(envelope.id)).map(getStoredFit)).toEqual(
    boxes.map((box) => (box.boxFit ? 'box' : undefined)),
  );

  const sealedItem = await prisma.envelopeItem.findFirstOrThrow({
    where: { envelopeId: envelope.id },
    include: { documentData: true },
  });

  return { sealed: await getFileServerSide(sealedItem.documentData), signingPage };
};

const RENDER_SCALE = 4;

const renderPageOne = async (pdfBytes: Uint8Array) => {
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(pdfBytes), standardFontDataUrl: STANDARD_FONTS })
    .promise;
  const pdfPage = await pdf.getPage(1);
  const viewport = pdfPage.getViewport({ scale: RENDER_SCALE });
  const canvas = createCanvas(viewport.width, viewport.height);
  const canvasContext = canvas.getContext('2d');

  // @ts-expect-error @napi-rs/canvas satisfies runtime requirements for pdfjs
  await pdfPage.render({ canvas, canvasContext, viewport }).promise;

  return { canvasContext, viewport };
};

/** The box, in points, of the dark pixels in a region of page 1. */
const measureInkPt = async (pdfBytes: Uint8Array, region: BoxPt) => {
  const { canvasContext, viewport } = await renderPageOne(pdfBytes);

  const left = Math.max(0, Math.floor(region.x * RENDER_SCALE));
  const top = Math.max(0, Math.floor(region.y * RENDER_SCALE));
  const width = Math.min(viewport.width - left, Math.ceil(region.width * RENDER_SCALE));
  const height = Math.min(viewport.height - top, Math.ceil(region.height * RENDER_SCALE));
  const { data } = canvasContext.getImageData(left, top, width, height);

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const offset = (row * width + column) * 4;

      if (data[offset] < 140 && data[offset + 1] < 140 && data[offset + 2] < 140) {
        minX = Math.min(minX, column);
        maxX = Math.max(maxX, column);
        minY = Math.min(minY, row);
        maxY = Math.max(maxY, row);
      }
    }
  }

  if (!Number.isFinite(minX)) {
    return null;
  }

  return {
    left: (left + minX) / RENDER_SCALE,
    right: (left + maxX + 1) / RENDER_SCALE,
    top: (top + minY) / RENDER_SCALE,
    bottom: (top + maxY + 1) / RENDER_SCALE,
    height: (maxY - minY + 1) / RENDER_SCALE,
    width: (maxX - minX + 1) / RENDER_SCALE,
  };
};

// Four box heights above the box, one box width each side, 3 pt below.
const regionAround = (box: BoxPt): BoxPt => ({
  x: box.x - box.width,
  y: box.y + box.height - box.height * 4,
  width: box.width * 3,
  height: box.height * 4 + 3,
});

/** Pixels drawn (anything not near-white) inside and outside the box (0.5 pt tolerance). */
const countDrawnOutsideBox = async (pdfBytes: Uint8Array, box: BoxPt, region = regionAround(box)) => {
  const { canvasContext } = await renderPageOne(pdfBytes);
  const regionWidth = Math.round(region.width * RENDER_SCALE);
  const { data } = canvasContext.getImageData(
    Math.round(region.x * RENDER_SCALE),
    Math.round(region.y * RENDER_SCALE),
    regionWidth,
    Math.round(region.height * RENDER_SCALE),
  );

  let outside = 0;
  let inside = 0;

  for (let offset = 0; offset < data.length; offset += 4) {
    const xPt = region.x + ((offset / 4) % regionWidth) / RENDER_SCALE;
    const yPt = region.y + Math.floor(offset / 4 / regionWidth) / RENDER_SCALE;
    const isInsideBox =
      xPt >= box.x - 0.5 && xPt <= box.x + box.width + 0.5 && yPt >= box.y - 0.5 && yPt <= box.y + box.height + 0.5;

    // A region that runs off the page reads as transparent black (alpha 0): not drawn.
    if (data[offset + 3] > 0 && data[offset] < 235) {
      if (isInsideBox) {
        inside++;
      } else {
        outside++;
      }
    }
  }

  return { inside, outside };
};

test('a drawn signature in box-fit fields stays inside each box, on its line, the same on the signing page and in the seal', async ({
  browser,
  request,
}) => {
  test.setTimeout(240_000);

  const onLine: SeededBox = { x: 200, y: 150, width: 72, height: 15, boxFit: true };
  const wideFlat: SeededBox = { x: 150, y: 250, width: 250, height: 14, boxFit: true };
  const tallNarrow: SeededBox = { x: 250, y: 560, width: 40, height: 60, boxFit: true };
  const smallest: SeededBox = { x: 250, y: 320, width: 36, height: 12, boxFit: true };
  const boxes = [onLine, wideFlat, tallNarrow, smallest];

  const { sealed, signingPage } = await signAndSeal({ browser, request, boxes, signature: { drawn: true } });

  for (const [index, box] of boxes.entries()) {
    const { inside, outside } = await countDrawnOutsideBox(sealed, box);

    expect(inside, `ink inside box ${index}`).toBeGreaterThan(0);
    expect(outside, `ink outside box ${index}`).toBe(0);

    const ink = await measureInkPt(sealed, regionAround(box));

    if (!ink) {
      throw new Error(`No signature ink for box ${index}`);
    }

    // The ink fills the box in one direction (height or width, less 0.5 pt padding each side).
    const fillsHeight = ink.height >= box.height - 2;
    const fillsWidth = ink.width >= box.width - 2;

    expect(fillsHeight || fillsWidth, `ink fills box ${index}`).toBe(true);

    // It sits on the line: its bottom on the box bottom, less the 0.5 pt padding.
    expect(Math.abs(ink.bottom - (box.y + box.height - 0.5)), `bottom of box ${index}`).toBeLessThan(0.75);

    // Centred across the box.
    expect(Math.abs((ink.left + ink.right) / 2 - (box.x + box.width / 2)), `centre of box ${index}`).toBeLessThan(1);

    // The signing page draws the image inside the box, where the seal puts the ink.
    const onScreen = signingPage[index];

    expect(onScreen).not.toBeNull();
    expect(onScreen?.top ?? 0).toBeGreaterThanOrEqual(box.y - 0.5);
    expect(onScreen?.bottom ?? 0).toBeLessThanOrEqual(box.y + box.height + 0.5);
    expect(onScreen?.left ?? 0).toBeGreaterThanOrEqual(box.x - 0.5);
    expect(onScreen?.right ?? 0).toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(Math.abs((onScreen?.top ?? 0) - ink.top)).toBeLessThan(1);
    expect(Math.abs((onScreen?.bottom ?? 0) - ink.bottom)).toBeLessThan(1);
  }
});

test('in one document a field without the marker keeps the final38 layout and a box-fit field does not', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);

  const oldField: SeededBox = { x: 120, y: 400, width: 72, height: 15, boxFit: false };
  const newField: SeededBox = { x: 380, y: 400, width: 72, height: 15, boxFit: true };

  const { sealed } = await signAndSeal({
    browser,
    request,
    boxes: [oldField, newField],
    signature: { drawn: true },
  });

  // The old field: drawn above its box, as sig-size.spec.ts checks in full.
  const oldInk = await measureInkPt(sealed, regionAround(oldField));

  expect(oldInk?.height ?? 0).toBeGreaterThan(oldField.height * 1.8);
  expect(oldInk?.height ?? 0).toBeLessThanOrEqual(oldField.height * SOLIDTEN_SIGNATURE_IMAGE_HEIGHT_SCALE + 0.5);
  expect(Math.abs((oldInk?.bottom ?? 0) - (oldField.y + oldField.height))).toBeLessThan(0.75);

  // The new field: inside its box.
  const { inside, outside } = await countDrawnOutsideBox(sealed, newField);

  expect(inside).toBeGreaterThan(0);
  expect(outside).toBe(0);
});

test('a long typed name shrinks to fit a box-fit field; a short one keeps its font size', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);

  const box: SeededBox = { x: 200, y: 400, width: 72, height: 15, boxFit: true };

  const long = await signAndSeal({
    browser,
    request,
    boxes: [box],
    signature: { typed: 'Alexandra Montgomery' },
  });

  // At 14 pt this name is wider than the 72 pt box. It shrinks to fit (above the 6 pt floor), never runs on.
  expect(long.signingPage[0]?.fontSize ?? 99).toBeLessThan(14);

  const { inside, outside } = await countDrawnOutsideBox(long.sealed, box);

  expect(inside).toBeGreaterThan(0);
  expect(outside).toBe(0);

  const short = await signAndSeal({ browser, request, boxes: [box], signature: { typed: 'Al Ng' } });

  expect(short.signingPage[0]?.fontSize).toBe(14);

  const shortInk = await measureInkPt(short.sealed, regionAround(box));

  expect(shortInk).not.toBeNull();
  expect(shortInk?.top ?? 0).toBeGreaterThanOrEqual(box.y - 0.5);
  expect(shortInk?.bottom ?? 0).toBeLessThanOrEqual(box.y + box.height + 0.5);
});

test.describe('the editor marks new signature fields', () => {
  test.beforeEach(async ({ page }) => {
    // The test code runs through tsx, whose output calls __name() inside page.evaluate callbacks.
    await page.addInitScript('window.__name = window.__name || ((f) => f);');
  });

  const openFieldsStep = async (page: Page, { user, team, envelope }: ApiSeedResult) => {
    await apiSignin({
      page,
      email: user.email,
      redirectPath: `/t/${team.url}/documents/${envelope.id}/edit?step=addFields`,
    });

    await expect(page.locator('.konva-container canvas').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1_000);
  };

  test('a placed signature field carries the marker through a side panel edit; a stored field gets none', async ({
    page,
    request,
  }) => {
    const seeded = await apiSeedDraftDocument(request, {
      pdfFile: { name: 'sig-fit-editor.pdf', data: await createBlankLetterPdf() },
      recipients: [
        {
          email: `sig-fit-editor-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.documenso.com`,
          name: 'Sig Fit Signer',
        },
      ],
      fieldsPerRecipient: [[signatureField({ x: 360, y: 300, width: 72, height: 15, boxFit: false })]],
    });

    await openFieldsStep(page, seeded);

    const canvas = page.locator('.konva-container canvas').first();
    const canvasBox = await canvas.boundingBox();

    if (!canvasBox) {
      throw new Error('No canvas');
    }

    const scale = canvasBox.width / PAGE.width;

    await page.getByRole('button', { name: 'Signature', exact: true }).click();
    await canvas.click({ position: { x: 200 * scale, y: 600 * scale } });

    await expect.poll(async () => (await getStoredFields(seeded.envelope.id)).length, { timeout: 15_000 }).toBe(2);

    const [old, placed] = await getStoredFields(seeded.envelope.id);

    expect(getStoredFit(old)).toBeUndefined();
    expect(getStoredFit(placed)).toBe('box');

    // The new field is selected: a font size change in the side panel keeps the marker.
    await page.getByTestId('field-form-fontSize').fill('12');

    await expect
      .poll(
        async () => {
          const [, stored] = await getStoredFields(seeded.envelope.id);

          return (stored.fieldMeta as { fontSize?: number } | null)?.fontSize;
        },
        { timeout: 15_000 },
      )
      .toBe(12);

    const [oldAfter, placedAfter] = await getStoredFields(seeded.envelope.id);

    expect(getStoredFit(placedAfter)).toBe('box');
    expect(getStoredFit(oldAfter)).toBeUndefined();
  });
});
