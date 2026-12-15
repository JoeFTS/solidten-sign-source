import type Konva from 'konva';

import type { TSolidTenSignatureFit } from '../../types/field-meta';
import { SIGNATURE_IMAGE_MAX_PIXELS } from '../../utils/signer-input-limits';
import {
  findEnlargeableInk,
  fitSignatureInk,
  fitSignatureInkInBox,
  getCachedImageScan,
  type InkBounds,
} from './solidten-signature-ink';

export type SignaturePlacement = {
  fieldX: number;
  fieldY: number;
  fieldWidth: number;
  fieldHeight: number;
  pageWidth: number;
  pageHeight: number;
  /** The field's `stSignatureFit`; undefined for a field placed before box fit existed. */
  fit?: TSolidTenSignatureFit;
};

type PixelSource = {
  width: number;
  height: number;
};

type ScratchContext = {
  drawImage: (image: never, x: number, y: number) => void;
  getImageData: (x: number, y: number, width: number, height: number) => ImageData;
};

/** An HTML canvas in the browser, a skia-canvas Canvas on the server. */
export type ScratchCanvas = PixelSource & {
  getContext: (type: '2d') => ScratchContext | null;
};

export const createBrowserScratchCanvas = (width: number, height: number): ScratchCanvas => {
  const canvas = document.createElement('canvas');

  canvas.width = width;
  canvas.height = height;

  // biome-ignore lint/suspicious/noExplicitAny: the DOM canvas satisfies ScratchCanvas at runtime.
  return canvas as any as ScratchCanvas;
};

/**
 * Lays out a decoded signature image on its Konva node, which arrives with upstream's fit inside
 * the box. A drawn signature or a transparent PNG (see `findEnlargeableInk`) has its empty margin
 * trimmed. In a box-fit field (`fit` 'box') the trimmed ink fills the box and stays inside it
 * (see `fitSignatureInkInBox`). In any other field it is drawn larger, within absolute caps,
 * sitting on the box's bottom edge (see `fitSignatureInk`). Every other image keeps upstream's
 * fit: an opaque image, one too large to scan, one the canvas cannot read, and (without box fit)
 * a box large enough that upstream's fit is the larger.
 *
 * Points are the field units in every mode: the editor and signing page render at the unscaled
 * PDF viewport, the seal at the PDF page size.
 */
export const layoutSignatureImage = (
  image: Konva.Image,
  content: string,
  placement: SignaturePlacement,
  createCanvas: (width: number, height: number) => ScratchCanvas,
) => {
  // biome-ignore lint/suspicious/noExplicitAny: Konva types the image as CanvasImageSource.
  const source = image.image() as any as PixelSource | undefined;

  if (!source?.width || !source?.height) {
    return;
  }

  const ink = scanImage(content, source, createCanvas);

  if (!ink) {
    return;
  }

  const layout =
    placement.fit === 'box'
      ? fitSignatureInkInBox({
          source: { width: source.width, height: source.height },
          ink,
          box: { width: placement.fieldWidth, height: placement.fieldHeight },
        })
      : fitSignatureInk({
          source: { width: source.width, height: source.height },
          ink,
          box: { x: placement.fieldX, y: placement.fieldY, width: placement.fieldWidth, height: placement.fieldHeight },
          page: { width: placement.pageWidth, height: placement.pageHeight },
          upstreamScale: image.width() / source.width,
        });

  if (!layout) {
    return;
  }

  image.position({ x: layout.x, y: layout.y });
  image.size({ width: layout.width, height: layout.height });
  image.crop(layout.crop);
};

const scanImage = (
  content: string,
  source: PixelSource,
  createCanvas: (width: number, height: number) => ScratchCanvas,
): InkBounds | null => {
  if (source.width * source.height > SIGNATURE_IMAGE_MAX_PIXELS) {
    return null;
  }

  // A failed read throws out of the cache, so a one-off canvas failure is not remembered for the
  // life of the server (the seal would then differ from the signing page).
  try {
    return getCachedImageScan(content, () => {
      const context = createCanvas(source.width, source.height).getContext('2d');

      if (!context) {
        throw new Error('No 2d context');
      }

      context.drawImage(source as never, 0, 0);

      const { data } = context.getImageData(0, 0, source.width, source.height);

      return findEnlargeableInk(data, source.width, source.height);
    });
  } catch {
    return null;
  }
};
