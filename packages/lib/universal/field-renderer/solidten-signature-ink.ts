import {
  SOLIDTEN_SIGNATURE_BOX_FIT_MIN_FONT_SIZE,
  SOLIDTEN_SIGNATURE_BOX_FIT_PADDING_PT,
  SOLIDTEN_SIGNATURE_IMAGE_HEIGHT_SCALE,
  SOLIDTEN_SIGNATURE_IMAGE_MAX_HEIGHT_PT,
  SOLIDTEN_SIGNATURE_IMAGE_MAX_WIDTH_PT,
  SOLIDTEN_SIGNATURE_IMAGE_WIDTH_SCALE,
  SOLIDTEN_SIGNATURE_INK_MAX_ZOOM,
  SOLIDTEN_SIGNATURE_MAX_INK_SHARE,
  SOLIDTEN_SIGNATURE_MAX_PAPER_SHARE,
  SOLIDTEN_SIGNATURE_TRANSPARENT_BORDER_BAND,
  SOLIDTEN_SIGNATURE_TRANSPARENT_BORDER_SHARE,
} from '../../constants/solidten-field-defaults';

export type InkBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type Size = {
  width: number;
  height: number;
};

export type SignatureImageLayout = {
  /** Relative to the field's top-left corner, in the same units as the page. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The part of the source image to draw, in source pixels. */
  crop: InkBounds;
};

// Anti-aliased stroke edges below this alpha count as background.
const INK_MIN_ALPHA = 16;

const OPAQUE_PAPER_MIN_ALPHA = 200;
const OPAQUE_PAPER_MIN_CHANNEL = 200;

const INK_BOUNDS_CACHE_MAX_ENTRIES = 64;

const isInk = (data: ArrayLike<number>, offset: number) => data[offset + 3] > INK_MIN_ALPHA;

const rowHasInk = (data: ArrayLike<number>, width: number, row: number) => {
  for (let column = 0; column < width; column++) {
    if (isInk(data, (row * width + column) * 4)) {
      return true;
    }
  }

  return false;
};

const columnHasInk = (data: ArrayLike<number>, width: number, column: number, top: number, bottom: number) => {
  for (let row = top; row <= bottom; row++) {
    if (isInk(data, (row * width + column) * 4)) {
      return true;
    }
  }

  return false;
};

/**
 * The smallest box holding every pixel of RGBA data that is not transparent, or null when the
 * image is fully transparent. Scans in from each edge and stops at the first ink, so the usual
 * signature costs far less than one pass over the image.
 */
export const findInkBounds = (data: ArrayLike<number>, width: number, height: number): InkBounds | null => {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return null;
  }

  let top = 0;

  while (top < height && !rowHasInk(data, width, top)) {
    top++;
  }

  if (top === height) {
    return null;
  }

  let bottom = height - 1;

  while (bottom > top && !rowHasInk(data, width, bottom)) {
    bottom--;
  }

  let left = 0;

  while (left < width - 1 && !columnHasInk(data, width, left, top, bottom)) {
    left++;
  }

  let right = width - 1;

  while (right > left && !columnHasInk(data, width, right, top, bottom)) {
    right--;
  }

  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
};

/** The share of the pixels in the outer band of RGBA data (each edge's `band` share) with alpha 0. */
export const getTransparentBorderShare = (
  data: ArrayLike<number>,
  width: number,
  height: number,
  band = SOLIDTEN_SIGNATURE_TRANSPARENT_BORDER_BAND,
) => {
  const bandX = Math.max(1, Math.round(width * band));
  const bandY = Math.max(1, Math.round(height * band));

  let total = 0;
  let transparent = 0;

  for (let row = 0; row < height; row++) {
    const isEdgeRow = row < bandY || row >= height - bandY;

    for (let column = 0; column < width; column++) {
      if (!isEdgeRow && column >= bandX && column < width - bandX) {
        column = width - bandX - 1;
        continue;
      }

      total++;

      if (data[(row * width + column) * 4 + 3] === 0) {
        transparent++;
      }
    }
  }

  return total === 0 ? 0 : transparent / total;
};

// Opaque and light: the paper of a photo or scan, which would cover the text under it.
const isOpaquePaper = (data: ArrayLike<number>, offset: number) =>
  data[offset + 3] >= OPAQUE_PAPER_MIN_ALPHA &&
  data[offset] >= OPAQUE_PAPER_MIN_CHANNEL &&
  data[offset + 1] >= OPAQUE_PAPER_MIN_CHANNEL &&
  data[offset + 2] >= OPAQUE_PAPER_MIN_CHANNEL;

/** The share of a box's pixels that are ink, and the share of that ink that is opaque light paper. */
const describeInk = (data: ArrayLike<number>, width: number, box: InkBounds) => {
  let inkPixels = 0;
  let paperPixels = 0;

  for (let row = box.y; row < box.y + box.height; row++) {
    for (let column = box.x; column < box.x + box.width; column++) {
      const offset = (row * width + column) * 4;

      if (isInk(data, offset)) {
        inkPixels++;

        if (isOpaquePaper(data, offset)) {
          paperPixels++;
        }
      }
    }
  }

  return { inkShare: inkPixels / (box.width * box.height), paperShare: paperPixels / inkPixels };
};

/**
 * The ink of a signature image that may be drawn larger than its box, or null when it must keep
 * upstream's fit inside the box.
 *
 * Only an image with a real transparent background qualifies (a pad drawing, a transparent PNG):
 * nearly all of its outer band is fully transparent, and the ink, found by alpha, is strokes,
 * not a filled block or light paper. Drawn larger, such an image adds only its strokes to the
 * page. Any opaque image (a JPG, a photo, a scan on paper) would bring its paper, shadow or frame
 * over the text around the box. The upload pad letterboxes an opaque image on a transparent
 * canvas, so a transparent border alone does not prove a transparent image: the filled ink box
 * catches it, and the light-paper share catches paper that does not fill its box (a tilted
 * photo of a sheet, a cut-out).
 */
export const findEnlargeableInk = (data: ArrayLike<number>, width: number, height: number): InkBounds | null => {
  if (getTransparentBorderShare(data, width, height) < SOLIDTEN_SIGNATURE_TRANSPARENT_BORDER_SHARE) {
    return null;
  }

  const ink = findInkBounds(data, width, height);

  if (!ink) {
    return null;
  }

  const { inkShare, paperShare } = describeInk(data, width, ink);

  if (inkShare > SOLIDTEN_SIGNATURE_MAX_INK_SHARE || paperShare > SOLIDTEN_SIGNATURE_MAX_PAPER_SHARE) {
    return null;
  }

  return ink;
};

type FitSignatureInkOptions = {
  source: Size;
  ink: InkBounds;
  /** The field's box on the page, in PDF points. */
  box: InkBounds;
  page: Size;
  /** Source pixels to points of upstream's fit of the whole image inside the box. */
  upstreamScale: number;
  heightScale?: number;
  widthScale?: number;
  maxHeight?: number;
  maxWidth?: number;
  maxZoom?: number;
};

/**
 * Where to draw a signature image's ink: fitted, aspect ratio kept, into an area `widthScale` x
 * `heightScale` times the box but at most `maxWidth` x `maxHeight` points, the ink's bottom on
 * the box's bottom edge and centred on the box, moved or shrunk only to stay on the page.
 *
 * Returns null when that ink would be no larger than in upstream's fit inside the box, so the
 * caller keeps upstream's layout: a box drawn large shows its signature as it always did.
 */
export const fitSignatureInk = ({
  source,
  ink,
  box,
  page,
  upstreamScale,
  heightScale = SOLIDTEN_SIGNATURE_IMAGE_HEIGHT_SCALE,
  widthScale = SOLIDTEN_SIGNATURE_IMAGE_WIDTH_SCALE,
  maxHeight = SOLIDTEN_SIGNATURE_IMAGE_MAX_HEIGHT_PT,
  maxWidth = SOLIDTEN_SIGNATURE_IMAGE_MAX_WIDTH_PT,
  maxZoom = SOLIDTEN_SIGNATURE_INK_MAX_ZOOM,
}: FitSignatureInkOptions): SignatureImageLayout | null => {
  const boxBottom = box.y + box.height;
  const boxCentreX = box.x + box.width / 2;

  const areaWidth = Math.min(box.width * widthScale, maxWidth, page.width);
  const areaHeight = Math.min(box.height * heightScale, maxHeight, Math.max(boxBottom, box.height));

  const wholeImageScale = Math.min(areaWidth / source.width, areaHeight / source.height);
  const scale = Math.min(areaWidth / ink.width, areaHeight / ink.height, wholeImageScale * maxZoom);

  if (scale <= upstreamScale) {
    return null;
  }

  const width = ink.width * scale;
  const height = ink.height * scale;

  const pageX = Math.min(Math.max(boxCentreX - width / 2, 0), Math.max(page.width - width, 0));
  const pageY = boxBottom - height;

  return { x: pageX - box.x, y: pageY - box.y, width, height, crop: ink };
};

type FitSignatureInkInBoxOptions = {
  source: Size;
  ink: InkBounds;
  /** The field's box size, in PDF points. */
  box: Size;
  padding?: number;
  maxZoom?: number;
};

/**
 * Box fit: where to draw a signature image's ink so that it lies wholly inside the field's box.
 * The trimmed ink is fitted, aspect ratio kept, into the box less `padding` on each side,
 * centred across the box, its bottom on the padded bottom edge (it sits on the line). As in
 * `fitSignatureInk`, the ink is never drawn more than `maxZoom` times larger than the whole
 * stored image would be in the same area, so a dot is not blown up into a blot.
 *
 * Unlike `fitSignatureInk` it always returns a layout: it is never larger than the box.
 */
export const fitSignatureInkInBox = ({
  source,
  ink,
  box,
  padding = SOLIDTEN_SIGNATURE_BOX_FIT_PADDING_PT,
  maxZoom = SOLIDTEN_SIGNATURE_INK_MAX_ZOOM,
}: FitSignatureInkInBoxOptions): SignatureImageLayout => {
  // A tiny box keeps at least 80% of each side for the ink.
  const pad = Math.max(0, Math.min(padding, box.width / 10, box.height / 10));

  const areaWidth = box.width - pad * 2;
  const areaHeight = box.height - pad * 2;

  const wholeImageScale = Math.min(areaWidth / source.width, areaHeight / source.height);
  const scale = Math.min(areaWidth / ink.width, areaHeight / ink.height, wholeImageScale * maxZoom);

  const width = ink.width * scale;
  const height = ink.height * scale;

  return {
    x: (box.width - width) / 2,
    y: box.height - pad - height,
    width,
    height,
    crop: ink,
  };
};

const TEXT_FIT_SAFETY = 0.98;

type FitSignatureTextFontSizeOptions = {
  /** The field's font size: the largest size the text may take. */
  fontSize: number;
  /** The text's size measured at `fontSize`, one line, in points. */
  measured: Size;
  /** The field's box size, in PDF points. */
  box: Size;
  minFontSize?: number;
};

/**
 * Box fit: the font size at which a typed signature fits the box's width and height. Text
 * size scales in proportion to the font size, so one measure at the field's font size is
 * enough. Never larger than the field's font size, never below `minFontSize`.
 */
export const fitSignatureTextFontSize = ({
  fontSize,
  measured,
  box,
  minFontSize = SOLIDTEN_SIGNATURE_BOX_FIT_MIN_FONT_SIZE,
}: FitSignatureTextFontSizeOptions): number => {
  if (measured.width <= 0 || measured.height <= 0 || box.width <= 0 || box.height <= 0) {
    return fontSize;
  }

  const factor = Math.min(box.width / measured.width, box.height / measured.height, 1);

  if (factor >= 1) {
    return fontSize;
  }

  // 2% under the exact fit: glyph widths do not scale exactly with the size, and text a hair
  // wider than the box would switch the overflow layout to run on past the box.
  return Math.max(fontSize * factor * TEXT_FIT_SAFETY, Math.min(minFontSize, fontSize));
};

// cyrb53: a 53-bit string hash. The key is a hash, not the data URL, because a data URL can be
// 2 MB and the cache lives as long as the server process.
const hashContent = (value: string) => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;

  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }

  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);

  return `${value.length}:${4294967296 * (2097151 & h2) + (h1 >>> 0)}`;
};

const scanCache = new Map<string, unknown>();

/**
 * The result of scanning one image content, computed once and kept for the next render of
 * the same signature. When `read` throws, nothing is cached and the error propagates.
 */
export const getCachedImageScan = <T>(content: string, read: () => T): T => {
  const key = hashContent(content);

  if (scanCache.has(key)) {
    return scanCache.get(key) as T;
  }

  const result = read();

  if (scanCache.size >= INK_BOUNDS_CACHE_MAX_ENTRIES) {
    const oldest = scanCache.keys().next().value;

    if (oldest !== undefined) {
      scanCache.delete(oldest);
    }
  }

  scanCache.set(key, result);

  return result;
};
