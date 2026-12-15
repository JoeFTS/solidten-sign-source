import { describe, expect, it } from 'vitest';

import {
  findEnlargeableInk,
  findInkBounds,
  fitSignatureInk,
  fitSignatureInkInBox,
  fitSignatureTextFontSize,
  getCachedImageScan,
  getTransparentBorderShare,
} from './solidten-signature-ink';

type Pixel = [number, number, number, number];

const INK: Pixel = [0, 0, 0, 255];
const WHITE: Pixel = [255, 255, 255, 255];
const CLEAR: Pixel = [0, 0, 0, 0];

const image = (width: number, height: number, background: Pixel, inked: Array<[number, number]>) => {
  const data = new Uint8ClampedArray(width * height * 4);

  for (let i = 0; i < width * height; i++) {
    data.set(background, i * 4);
  }

  for (const [x, y] of inked) {
    data.set(INK, (y * width + x) * 4);
  }

  return data;
};

const fillRect = (data: Uint8ClampedArray, width: number, rect: { x: number; y: number; w: number; h: number }) => {
  for (let row = rect.y; row < rect.y + rect.h; row++) {
    for (let column = rect.x; column < rect.x + rect.w; column++) {
      data.set(WHITE, (row * width + column) * 4);
    }
  }
};

// A diagonal stroke, 2 px thick, from (x0, y0) to (x1, y1) with x1 - x0 >= y1 - y0.
const stroke = (x0: number, y0: number, x1: number, y1: number): Array<[number, number]> => {
  const points: Array<[number, number]> = [];

  for (let x = x0; x <= x1; x++) {
    const y = Math.round(y0 + ((y1 - y0) * (x - x0)) / (x1 - x0));
    points.push([x, y], [x, y + 1]);
  }

  return points;
};

const PAGE = { width: 612, height: 792 };
const BOX = { x: 100, y: 400, width: 72, height: 15 };
const PAD = { width: 920, height: 400 };
const PAD_INK = { x: 87, y: 97, width: 677, height: 196 };
const upstreamScaleFor = (box: { width: number; height: number }, source = PAD) =>
  Math.min(box.width / source.width, box.height / source.height, 1);

describe('findInkBounds', () => {
  it('trims a transparent margin down to the ink, ignoring faint anti-aliasing', () => {
    const data = image(20, 10, CLEAR, [
      [4, 3],
      [15, 7],
      [9, 5],
    ]);
    data.set([0, 0, 0, 10], (9 * 20 + 0) * 4);

    expect(findInkBounds(data, 20, 10)).toEqual({ x: 4, y: 3, width: 12, height: 5 });
  });

  it('returns null for a fully transparent image, and for a size its data does not hold', () => {
    expect(findInkBounds(image(20, 10, CLEAR, []), 20, 10)).toBeNull();
    expect(findInkBounds(new Uint8ClampedArray(8), 20, 10)).toBeNull();
    expect(findInkBounds(new Uint8ClampedArray(0), 0, 0)).toBeNull();
  });
});

describe('findEnlargeableInk', () => {
  it('takes the strokes of a pad drawing on a transparent background', () => {
    const drawing = image(200, 100, CLEAR, stroke(30, 30, 170, 70));

    expect(findEnlargeableInk(drawing, 200, 100)).toEqual({ x: 30, y: 30, width: 141, height: 42 });
  });

  it('still takes a drawing whose stroke runs off the edge of the pad', () => {
    const drawing = image(200, 100, CLEAR, stroke(0, 40, 199, 60));

    expect(getTransparentBorderShare(drawing, 200, 100)).toBeGreaterThan(0.9);
    expect(findEnlargeableInk(drawing, 200, 100)).toEqual({ x: 0, y: 40, width: 200, height: 22 });
  });

  it('refuses any opaque image: white paper, a dark photo, an opaque PNG', () => {
    const onPaper = image(200, 100, WHITE, stroke(30, 30, 170, 70));
    const darkPhoto = image(200, 100, [40, 40, 40, 255], stroke(30, 30, 170, 70));

    expect(getTransparentBorderShare(onPaper, 200, 100)).toBe(0);
    expect(findEnlargeableInk(onPaper, 200, 100)).toBeNull();
    expect(findEnlargeableInk(darkPhoto, 200, 100)).toBeNull();
  });

  it('refuses an opaque photo the upload pad letterboxed or shrank onto its transparent canvas', () => {
    const letterboxed = image(200, 100, CLEAR, []);
    fillRect(letterboxed, 200, { x: 0, y: 30, w: 200, h: 40 });

    const shrunk = image(200, 100, CLEAR, []);
    fillRect(shrunk, 200, { x: 70, y: 35, w: 60, h: 30 });

    expect(findEnlargeableInk(letterboxed, 200, 100)).toBeNull();
    expect(getTransparentBorderShare(shrunk, 200, 100)).toBe(1);
    expect(findEnlargeableInk(shrunk, 200, 100)).toBeNull();
  });

  it('refuses light paper that does not fill its box, such as a tilted photo of a sheet', () => {
    const tilted = image(200, 100, CLEAR, stroke(80, 45, 120, 55));

    for (let row = 10; row < 90; row++) {
      const half = 40 - Math.abs(row - 50);

      for (let column = 100 - half; column < 100 + half; column++) {
        tilted.set(WHITE, (row * 200 + column) * 4);
      }
    }

    tilted.set(INK, (50 * 200 + 100) * 4);

    expect(findInkBounds(tilted, 200, 100)).toEqual({ x: 60, y: 11, width: 80, height: 79 });
    expect(findEnlargeableInk(tilted, 200, 100)).toBeNull();
  });

  it('refuses a background that is nearly but not fully transparent', () => {
    expect(findEnlargeableInk(image(200, 100, [255, 255, 255, 1], stroke(30, 30, 170, 70)), 200, 100)).toBeNull();
  });

  it('refuses a dot and a straight line, which keep the old fit', () => {
    const dot = image(200, 100, CLEAR, [
      [100, 50],
      [101, 50],
      [100, 51],
      [101, 51],
    ]);
    const line = image(200, 100, CLEAR, stroke(30, 60, 170, 60));

    expect(findEnlargeableInk(dot, 200, 100)).toBeNull();
    expect(findEnlargeableInk(line, 200, 100)).toBeNull();
  });
});

describe('fitSignatureInk', () => {
  const layoutFor = (ink: typeof PAD_INK, box = BOX, source = PAD) => {
    const layout = fitSignatureInk({
      source,
      ink,
      box,
      page: PAGE,
      upstreamScale: upstreamScaleFor(box, source),
      heightScale: 2.2,
      widthScale: 2,
      maxHeight: 36,
      maxWidth: 180,
      maxZoom: 3,
    });

    if (!layout) {
      throw new Error('Expected an enlarged layout');
    }

    return layout;
  };

  it('draws a typical signature taller than a small box, its bottom on the box bottom, centred', () => {
    const layout = layoutFor(PAD_INK);

    expect(layout.height).toBeCloseTo(15 * 2.2, 5);
    expect(layout.y + layout.height).toBeCloseTo(BOX.height, 5);
    expect(layout.x + layout.width / 2).toBeCloseTo(BOX.width / 2, 5);
    expect(layout.crop).toEqual(PAD_INK);
  });

  it('caps the ink at 36 pt tall and 180 pt wide on a large box', () => {
    const oldDefault = layoutFor(PAD_INK, { x: 100, y: 400, width: 88, height: 29 });
    const flat = layoutFor({ x: 0, y: 190, width: 900, height: 20 }, { x: 100, y: 400, width: 300, height: 30 });

    expect(oldDefault.height).toBeCloseTo(36, 5);
    expect(oldDefault.y + oldDefault.height).toBeCloseTo(29, 5);
    expect(flat.width).toBeCloseTo(180, 5);
    expect(flat.height).toBeLessThan(5);
  });

  it('keeps upstream fit when the box is so large that upstream draws the ink larger than the caps', () => {
    const huge = { x: 100, y: 300, width: 400, height: 200 };

    expect(
      fitSignatureInk({ source: PAD, ink: PAD_INK, box: huge, page: PAGE, upstreamScale: upstreamScaleFor(huge) }),
    ).toBeNull();
  });

  it('does not blow a tiny scribble up past the zoom limit', () => {
    const layout = layoutFor({ x: 400, y: 200, width: 20, height: 10 });
    const wholeImageScale = Math.min(144 / PAD.width, 33 / PAD.height);

    expect(layout.height).toBeCloseTo(10 * wholeImageScale * 3, 5);
  });

  it('stays on the page at the page corners', () => {
    const topLeft = layoutFor(PAD_INK, { x: 0, y: 2, width: 72, height: 15 });
    expect(topLeft.x).toBeGreaterThanOrEqual(0);
    expect(topLeft.height).toBeCloseTo(17, 5);
    expect(topLeft.y + topLeft.height).toBeCloseTo(15, 5);

    const right = layoutFor(PAD_INK, { x: PAGE.width - 72, y: 400, width: 72, height: 15 });
    expect(PAGE.width - 72 + right.x + right.width).toBeLessThanOrEqual(PAGE.width + 1e-9);
  });
});

describe('fitSignatureInkInBox (box-fit fields)', () => {
  const EPS = 1e-9;

  const expectInsideBox = (
    layout: { x: number; y: number; width: number; height: number },
    box: { width: number; height: number },
  ) => {
    expect(layout.x).toBeGreaterThanOrEqual(-EPS);
    expect(layout.y).toBeGreaterThanOrEqual(-EPS);
    expect(layout.x + layout.width).toBeLessThanOrEqual(box.width + EPS);
    expect(layout.y + layout.height).toBeLessThanOrEqual(box.height + EPS);
  };

  it('fits a typical signature wholly inside the 72 x 15 default box, on the line, centred', () => {
    const box = { width: 72, height: 15 };
    const layout = fitSignatureInkInBox({ source: PAD, ink: PAD_INK, box, padding: 0.5, maxZoom: 3 });

    expectInsideBox(layout, box);
    // The ink (aspect 3.45) is height-limited: it fills the padded height.
    expect(layout.height).toBeCloseTo(14, 5);
    expect(layout.width / layout.height).toBeCloseTo(PAD_INK.width / PAD_INK.height, 5);
    expect(layout.y + layout.height).toBeCloseTo(14.5, 5);
    expect(layout.x + layout.width / 2).toBeCloseTo(36, 5);
    expect(layout.crop).toEqual(PAD_INK);
  });

  it('keeps the ink inside a wide flat box, a tall narrow box and a tiny box', () => {
    const boxes = [
      { width: 300, height: 14 },
      { width: 40, height: 60 },
      { width: 36, height: 12 },
      { width: 4, height: 2 },
    ];

    for (const box of boxes) {
      const layout = fitSignatureInkInBox({ source: PAD, ink: PAD_INK, box });

      expectInsideBox(layout, box);
      expect(layout.width / layout.height).toBeCloseTo(PAD_INK.width / PAD_INK.height, 5);
    }

    const tall = fitSignatureInkInBox({ source: PAD, ink: PAD_INK, box: { width: 40, height: 60 } });

    // Width-limited: the ink fills the padded width and sits on the bottom of the box.
    expect(tall.width).toBeCloseTo(39, 5);
    expect(tall.y + tall.height).toBeCloseTo(59.5, 5);
  });

  it('keeps a very flat or very tall ink inside the box', () => {
    const box = { width: 72, height: 15 };

    expectInsideBox(fitSignatureInkInBox({ source: PAD, ink: { x: 0, y: 190, width: 900, height: 20 }, box }), box);
    expectInsideBox(fitSignatureInkInBox({ source: PAD, ink: { x: 400, y: 0, width: 30, height: 400 }, box }), box);
  });

  it('does not blow a tiny scribble up past the zoom limit', () => {
    const box = { width: 72, height: 15 };
    const ink = { x: 400, y: 200, width: 20, height: 10 };
    const layout = fitSignatureInkInBox({ source: PAD, ink, box, padding: 0.5, maxZoom: 3 });
    const wholeImageScale = Math.min(71 / PAD.width, 14 / PAD.height);

    expect(layout.height).toBeCloseTo(10 * wholeImageScale * 3, 5);
    expectInsideBox(layout, box);
  });

  it('leaves the final38 layout of an unmarked field unchanged', () => {
    // The same inputs as the final38 tests: unmarked fields still go through fitSignatureInk.
    const layout = fitSignatureInk({
      source: PAD,
      ink: PAD_INK,
      box: BOX,
      page: PAGE,
      upstreamScale: upstreamScaleFor(BOX),
    });

    expect(layout?.height).toBeCloseTo(33, 5);
    expect((layout?.y ?? 0) + (layout?.height ?? 0)).toBeCloseTo(15, 5);
  });
});

describe('fitSignatureTextFontSize (box-fit fields)', () => {
  it('keeps the field font size when the name fits', () => {
    expect(
      fitSignatureTextFontSize({ fontSize: 14, measured: { width: 50, height: 14 }, box: { width: 72, height: 15 } }),
    ).toBe(14);
  });

  it('never grows the font above the field font size', () => {
    expect(
      fitSignatureTextFontSize({ fontSize: 14, measured: { width: 20, height: 14 }, box: { width: 300, height: 60 } }),
    ).toBe(14);
  });

  it('shrinks a long name to fit the box width', () => {
    const size = fitSignatureTextFontSize({
      fontSize: 14,
      measured: { width: 144, height: 14 },
      box: { width: 72, height: 15 },
    });

    expect(size).toBeLessThan(7);
    expect((144 * size) / 14).toBeLessThanOrEqual(72);
  });

  it('shrinks to fit a box lower than the font', () => {
    const size = fitSignatureTextFontSize({
      fontSize: 18,
      measured: { width: 40, height: 18 },
      box: { width: 72, height: 12 },
    });

    expect(size).toBeLessThanOrEqual(12);
    expect(size).toBeGreaterThan(11);
  });

  it('stops at the minimum size for a name far too long for the box', () => {
    expect(
      fitSignatureTextFontSize({
        fontSize: 14,
        measured: { width: 1000, height: 14 },
        box: { width: 72, height: 15 },
        minFontSize: 6,
      }),
    ).toBe(6);
  });
});

describe('getCachedImageScan', () => {
  it('scans one image content once', () => {
    let reads = 0;
    const read = () => {
      reads++;

      return { x: 1, y: 2, width: 3, height: 4 };
    };

    const content = `data:image/png;base64,${'A'.repeat(1000)}${Math.random()}`;

    expect(getCachedImageScan(content, read)).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(getCachedImageScan(content, read)).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(getCachedImageScan(`${content}B`, () => null)).toBeNull();
    expect(reads).toBe(1);
  });
});
