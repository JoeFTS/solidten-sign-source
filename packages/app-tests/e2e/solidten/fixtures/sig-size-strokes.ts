import type { Locator, Page } from '@playwright/test';

/** A stroke as points in fractions of the pad (0..1 on each side). */
export type PadStroke = Array<[number, number]>;

/**
 * A cursive-looking stroke: a prolate cycloid (loops where the pen turns back) along a
 * baseline, with letter heights that vary from loop to loop.
 */
const cursive = ({
  x0,
  x1,
  baseline,
  height,
  loops,
  heights,
}: {
  x0: number;
  x1: number;
  baseline: number;
  height: number;
  loops: number;
  heights: number[];
}): PadStroke => {
  const points: PadStroke = [];
  const steps = loops * 16;
  const omega = (Math.PI * 2 * loops) / steps;
  const advance = (x1 - x0) / steps;
  const radius = (advance / omega) * 1.6;

  for (let step = 0; step <= steps; step++) {
    const loop = Math.min(heights.length - 1, Math.floor(step / 16));
    const lift = 0.5 - 0.5 * Math.cos(omega * step);

    points.push([x0 + advance * step - radius * Math.sin(omega * step), baseline - height * heights[loop] * lift]);
  }

  return points;
};

/** A long drawn signature: loops of different heights and an underline. */
export const SIG_SIZE_DRAWN_SIGNATURE: PadStroke[] = [
  cursive({
    x0: 0.12,
    x1: 0.8,
    baseline: 0.62,
    height: 0.34,
    loops: 9,
    heights: [1, 0.5, 0.6, 1.1, 0.4, 0.5, 0.9, 0.5, 0.4],
  }),
  [
    [0.1, 0.72],
    [0.4, 0.7],
    [0.7, 0.69],
    [0.86, 0.66],
  ],
];

/** Draws strokes on a signature pad canvas with the mouse, point by point. */
export const drawOnPad = async (page: Page, pad: Locator, strokes: PadStroke[]) => {
  const box = await pad.boundingBox();

  if (!box) {
    throw new Error('No signature pad');
  }

  for (const stroke of strokes) {
    const [first, ...rest] = stroke;

    await page.mouse.move(box.x + first[0] * box.width, box.y + first[1] * box.height);
    await page.mouse.down();

    for (const [x, y] of rest) {
      await page.mouse.move(box.x + x * box.width, box.y + y * box.height, { steps: 2 });
    }

    await page.mouse.up();
  }
};
