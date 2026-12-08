import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  SOLIDTEN_SIGNATURE_IMAGE_HEIGHT_SCALE,
  SOLIDTEN_SIGNATURE_IMAGE_MAX_HEIGHT_PT,
} from '@documenso/lib/constants/solidten-field-defaults';
import { getFileServerSide } from '@documenso/lib/universal/upload/get-file.server';
import { prisma } from '@documenso/prisma';
import { createCanvas } from '@napi-rs/canvas';
import { type Browser, expect, test } from '@playwright/test';
import { DocumentStatus, FieldType } from '@prisma/client';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

import { apiSeedPendingDocument } from '../fixtures/api-seeds';
import {
  CONTRACT_PAGE_HEIGHT_PT,
  CONTRACT_PAGE_WIDTH_PT,
  createBlankLetterPdf,
} from './fixtures/field-size-contract-pdf';
import { drawOnPad, SIG_SIZE_DRAWN_SIGNATURE } from './fixtures/sig-size-strokes';

/**
 * Solid Ten Sign: a drawn signature or a transparent upload is trimmed to its ink and drawn
 * larger than its small box, within absolute caps, sitting on the box's bottom edge, the same on
 * the signing page and in the sealed PDF. An opaque upload, a very large box and a typed
 * signature keep upstream's fit inside the box.
 */

test.describe.configure({ mode: 'parallel' });

const PAGE = { width: CONTRACT_PAGE_WIDTH_PT, height: CONTRACT_PAGE_HEIGHT_PT };
const STANDARD_FONTS = `${path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))}/standard_fonts/`;

type BoxPt = { x: number; y: number; width: number; height: number };

type SignatureInput = { typed: string } | { drawn: true } | { uploadPath: string };

const signatureField = (box: BoxPt) => ({
  type: FieldType.SIGNATURE,
  page: 1,
  positionX: (box.x / PAGE.width) * 100,
  positionY: (box.y / PAGE.height) * 100,
  width: (box.width / PAGE.width) * 100,
  height: (box.height / PAGE.height) * 100,
  fieldMeta: { type: 'signature', fontSize: 14 },
});

const signAndSeal = async ({
  browser,
  request,
  boxes,
  signature,
  pdf,
}: {
  browser: Browser;
  request: Parameters<typeof apiSeedPendingDocument>[0];
  boxes: BoxPt[];
  signature: SignatureInput;
  pdf?: Buffer;
}) => {
  const { envelope, distributeResult } = await apiSeedPendingDocument(request, {
    pdfFile: { name: 'sig-size.pdf', data: pdf ?? (await createBlankLetterPdf()) },
    recipients: [
      {
        email: `sig-size-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.documenso.com`,
        name: 'Sam Rivera',
      },
    ],
    fieldsPerRecipient: [boxes.map(signatureField)],
  });

  const fields = await prisma.field.findMany({ where: { envelopeId: envelope.id }, orderBy: { id: 'asc' } });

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
  } else if ('drawn' in signature) {
    await page.getByRole('tab', { name: 'Draw' }).click();
    await drawOnPad(page, page.getByTestId('signature-pad-draw'), SIG_SIZE_DRAWN_SIGNATURE);
  } else {
    await page.getByRole('tab', { name: 'Upload' }).click();
    await page.getByRole('dialog').locator('input[type="file"]').setInputFiles(signature.uploadPath);
    await expect(page.getByRole('button', { name: 'Next' })).toBeEnabled();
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

  // Where the signing page draws each signature image, in points.
  const signingPage = await page.evaluate(
    ({ ids, pageWidthPt }) => {
      // biome-ignore lint/suspicious/noExplicitAny: Konva on the page.
      const stage = (window as any).Konva.stages.find((candidate: any) => candidate.attrs.id === 'page-1');
      const toPt = pageWidthPt / stage.width();

      return ids.map((id) => {
        const rect = stage.findOne(`#${id}`)?.findOne('Image')?.getClientRect({ skipStroke: true });

        if (!rect) {
          return null;
        }

        return {
          left: rect.x * toPt,
          top: rect.y * toPt,
          right: (rect.x + rect.width) * toPt,
          bottom: (rect.y + rect.height) * toPt,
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

  const sealedItem = await prisma.envelopeItem.findFirstOrThrow({
    where: { envelopeId: envelope.id },
    include: { documentData: true },
  });

  return { sealed: await getFileServerSide(sealedItem.documentData), signingPage };
};

const renderPageOne = async (pdfBytes: Uint8Array, renderScale: number) => {
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(pdfBytes), standardFontDataUrl: STANDARD_FONTS })
    .promise;
  const pdfPage = await pdf.getPage(1);
  const viewport = pdfPage.getViewport({ scale: renderScale });
  const canvas = createCanvas(viewport.width, viewport.height);
  const canvasContext = canvas.getContext('2d');

  // @ts-expect-error @napi-rs/canvas satisfies runtime requirements for pdfjs
  await pdfPage.render({ canvas, canvasContext, viewport }).promise;

  return { canvasContext, viewport };
};

const RENDER_SCALE = 4;

/** The box, in points, of the dark pixels in a region of page 1. */
const measureInkPt = async (pdfBytes: Uint8Array, region: BoxPt) => {
  const { canvasContext, viewport } = await renderPageOne(pdfBytes, RENDER_SCALE);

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

test('a drawn signature is drawn larger than its box, on its bottom edge, the same on the signing page and in the seal', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);

  const onLine: BoxPt = { x: 200, y: 400, width: 72, height: 15 };
  const atTopEdge: BoxPt = { x: 400, y: 3, width: 72, height: 15 };

  const { sealed, signingPage } = await signAndSeal({
    browser,
    request,
    boxes: [onLine, atTopEdge],
    signature: { drawn: true },
  });

  const ink = await measureInkPt(sealed, regionAround(onLine));

  if (!ink) {
    throw new Error('No signature ink in the sealed PDF');
  }

  // The old rule sealed this signature about 7 pt tall in the 15 pt box.
  expect(ink.height).toBeGreaterThan(onLine.height * 1.8);
  expect(ink.height).toBeLessThanOrEqual(onLine.height * SOLIDTEN_SIGNATURE_IMAGE_HEIGHT_SCALE + 0.5);
  expect(Math.abs(ink.bottom - (onLine.y + onLine.height))).toBeLessThan(0.75);
  expect(Math.abs((ink.left + ink.right) / 2 - (onLine.x + onLine.width / 2))).toBeLessThan(1);

  // The signing page draws the image where the seal puts the ink.
  const onScreen = signingPage[0];

  expect(onScreen).not.toBeNull();
  expect(Math.abs((onScreen?.top ?? 0) - ink.top)).toBeLessThan(1);
  expect(Math.abs((onScreen?.bottom ?? 0) - ink.bottom)).toBeLessThan(1);
  expect(Math.abs((onScreen?.left ?? 0) - ink.left)).toBeLessThan(1);
  expect(Math.abs((onScreen?.right ?? 0) - ink.right)).toBeLessThan(1);

  // 3 pt from the top of the page there is room for 18 pt, not 33: the signature shrinks to fit,
  // keeping its shape, rather than running off the page.
  const edgeInk = await measureInkPt(sealed, { x: atTopEdge.x - 72, y: 0, width: 216, height: 21 });

  if (!edgeInk) {
    throw new Error('No signature ink at the page edge');
  }

  expect(edgeInk.height).toBeGreaterThan(atTopEdge.height);
  expect(edgeInk.height).toBeLessThanOrEqual(atTopEdge.y + atTopEdge.height + 0.25);
  expect(edgeInk.width / edgeInk.height).toBeCloseTo(ink.width / ink.height, 0);
  expect(Math.abs(edgeInk.bottom - (atTopEdge.y + atTopEdge.height))).toBeLessThan(0.75);
});

const countDrawnOutsideBox = async (pdfBytes: Uint8Array, box: BoxPt, region = regionAround(box)) => {
  const { canvasContext } = await renderPageOne(pdfBytes, RENDER_SCALE);
  const regionWidth = region.width * RENDER_SCALE;
  const { data } = canvasContext.getImageData(
    region.x * RENDER_SCALE,
    region.y * RENDER_SCALE,
    regionWidth,
    region.height * RENDER_SCALE,
  );

  let outside = 0;
  let inside = 0;

  for (let offset = 0; offset < data.length; offset += 4) {
    const xPt = region.x + ((offset / 4) % regionWidth) / RENDER_SCALE;
    const yPt = region.y + Math.floor(offset / 4 / regionWidth) / RENDER_SCALE;
    const isInsideBox =
      xPt >= box.x - 0.5 && xPt <= box.x + box.width + 0.5 && yPt >= box.y - 0.5 && yPt <= box.y + box.height + 0.5;

    if (data[offset] < 235) {
      if (isInsideBox) {
        inside++;
      } else {
        outside++;
      }
    }
  }

  return { inside, outside };
};

test('an uploaded transparent PNG is drawn larger, like a drawn signature', async ({ browser, request }) => {
  test.setTimeout(180_000);

  const transparent = createCanvas(600, 240);
  const context = transparent.getContext('2d');
  context.strokeStyle = '#000000';
  context.lineWidth = 8;
  context.beginPath();
  context.moveTo(60, 170);
  context.bezierCurveTo(140, 20, 200, 220, 280, 90);
  context.bezierCurveTo(340, 10, 420, 220, 540, 120);
  context.stroke();

  const uploadPath = test.info().outputPath('transparent-signature.png');
  fs.writeFileSync(uploadPath, transparent.toBuffer('image/png'));

  const box: BoxPt = { x: 264, y: 400, width: 72, height: 15 };
  const { sealed, signingPage } = await signAndSeal({ browser, request, boxes: [box], signature: { uploadPath } });
  const ink = await measureInkPt(sealed, regionAround(box));

  expect(ink?.height ?? 0).toBeGreaterThan(box.height * 1.8);
  expect(Math.abs((ink?.bottom ?? 0) - (box.y + box.height))).toBeLessThan(0.75);
  expect(Math.abs((signingPage[0]?.top ?? 0) - (ink?.top ?? 0))).toBeLessThan(1);
});

test('an opaque photo upload with a dark shadow keeps the old fit inside its box', async ({ browser, request }) => {
  test.setTimeout(180_000);

  // A phone photo of a signature on white paper, a dark shadow over the left half.
  const photo = createCanvas(600, 240);
  const photoContext = photo.getContext('2d');
  photoContext.fillStyle = '#ffffff';
  photoContext.fillRect(0, 0, 600, 240);
  photoContext.fillStyle = 'rgb(60, 60, 60)';
  photoContext.fillRect(0, 0, 300, 240);
  photoContext.strokeStyle = '#000000';
  photoContext.lineWidth = 8;
  photoContext.beginPath();
  photoContext.moveTo(60, 170);
  photoContext.bezierCurveTo(200, 20, 360, 220, 540, 120);
  photoContext.stroke();

  const uploadPath = test.info().outputPath('photo-with-shadow.jpg');
  fs.writeFileSync(uploadPath, photo.toBuffer('image/jpeg'));

  const box: BoxPt = { x: 200, y: 400, width: 72, height: 15 };
  const { sealed, signingPage } = await signAndSeal({ browser, request, boxes: [box], signature: { uploadPath } });

  const onScreen = signingPage[0];

  expect(onScreen).not.toBeNull();
  expect(onScreen?.top ?? 0).toBeGreaterThanOrEqual(box.y - 0.5);
  expect(onScreen?.bottom ?? 0).toBeLessThanOrEqual(box.y + box.height + 0.5);
  expect(onScreen?.left ?? 0).toBeGreaterThanOrEqual(box.x - 0.5);
  expect(onScreen?.right ?? 0).toBeLessThanOrEqual(box.x + box.width + 0.5);

  const { inside, outside } = await countDrawnOutsideBox(sealed, box);

  expect(inside).toBeGreaterThan(0);
  expect(outside).toBe(0);
});

test('a large box caps the signature at 36 pt, and a very large box keeps the old fit', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);

  const oldDefault: BoxPt = { x: 60, y: 150, width: 88, height: 29 };
  const wide: BoxPt = { x: 60, y: 300, width: 300, height: 50 };
  const veryLarge: BoxPt = { x: 100, y: 450, width: 400, height: 200 };

  const { sealed, signingPage } = await signAndSeal({
    browser,
    request,
    boxes: [oldDefault, wide, veryLarge],
    signature: { drawn: true },
  });

  for (const [index, box] of [oldDefault, wide].entries()) {
    const ink = await measureInkPt(sealed, { x: box.x - 50, y: box.y + box.height - 50, width: 400, height: 53 });

    // Upstream's fit drew this signature about 12 pt (88 x 29) and 20 pt (300 x 50) tall.
    expect(ink?.height ?? 0).toBeGreaterThan(30);
    expect(ink?.height ?? 0).toBeLessThanOrEqual(SOLIDTEN_SIGNATURE_IMAGE_MAX_HEIGHT_PT + 0.5);
    expect(Math.abs((ink?.bottom ?? 0) - (box.y + box.height))).toBeLessThan(0.75);
    expect(Math.abs((signingPage[index]?.top ?? 0) - (ink?.top ?? 0))).toBeLessThan(1);
  }

  // Upstream's fit of the whole pad in 400 x 200 draws the ink larger than the caps: kept as it was,
  // centred inside the box.
  const { inside, outside } = await countDrawnOutsideBox(sealed, veryLarge, {
    x: veryLarge.x - 50,
    y: veryLarge.y - 50,
    width: veryLarge.width + 100,
    height: veryLarge.height + 100,
  });
  const largeInk = await measureInkPt(sealed, veryLarge);

  expect(inside).toBeGreaterThan(0);
  expect(outside).toBe(0);
  expect(largeInk?.height ?? 0).toBeGreaterThan(SOLIDTEN_SIGNATURE_IMAGE_MAX_HEIGHT_PT);
});

test('a typed signature seals inside its box as before', async ({ browser, request }) => {
  test.setTimeout(180_000);

  const box: BoxPt = { x: 200, y: 400, width: 72, height: 15 };

  const { sealed } = await signAndSeal({ browser, request, boxes: [box], signature: { typed: 'Alex Morgan' } });
  const ink = await measureInkPt(sealed, regionAround(box));

  expect(ink).not.toBeNull();
  expect(ink?.top).toBeGreaterThanOrEqual(box.y - 0.5);
  expect(ink?.bottom).toBeLessThanOrEqual(box.y + box.height + 0.5);
});
