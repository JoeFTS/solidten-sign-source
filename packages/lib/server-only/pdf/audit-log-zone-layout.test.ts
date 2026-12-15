// sort-imports-ignore
import '../konva/skia-backend';

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FontLibrary } from '@documenso/skia-canvas';
import Konva from 'konva';
import { beforeAll, describe, expect, it } from 'vitest';

import { breakBeforeToKeepTogether } from '../../utils/signer-time-zone';
import { measureWithKonva } from './render-audit-logs';

const fontPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../apps/remix/public/fonts/inter-variablefont_opsz,wght.ttf',
);

// The audit-log row description style (render-audit-logs.ts): Inter, text-sm.
const style = (width: number) => ({ width, fontFamily: 'Inter', fontSize: 9 });

const layOut = (text: string, width: number) =>
  new Konva.Text({ ...style(width), text }).textArr.map((line) => line.text);

const description = 'Jo Signer signed the document (device time zone Etc/GMT-14 (UTC+14), reported by browser)';
const zone = 'Etc/GMT-14 (UTC+14)';

describe('audit-log PDF: the signer zone stays on one line, in ASCII', () => {
  beforeAll(() => {
    if (!FontLibrary.has('Inter')) {
      FontLibrary.use({ Inter: [fontPath] });
    }
  });

  it('Konva alone splits the zone at its hyphen for some widths (the problem this fixes)', () => {
    const splitWidths = [];

    for (let width = 80; width <= 400; width += 2) {
      if (!layOut(description, width).some((line) => line.includes(zone))) {
        splitWidths.push(width);
      }
    }

    expect(splitWidths.length).toBeGreaterThan(0);
  });

  it('with the line break, every width keeps the whole zone on one line', () => {
    for (let width = 110; width <= 400; width += 2) {
      const text = breakBeforeToKeepTogether(description, zone, measureWithKonva(style(width)));
      const lines = layOut(text, width);

      expect(
        lines.some((line) => line.includes(zone)),
        `width ${width}: ${JSON.stringify(lines)}`,
      ).toBe(true);
      // Plain ASCII hyphen: a PDF text search for "Etc/GMT-14" finds it.
      expect(text).toContain('Etc/GMT-14');
      expect(text).not.toContain('‑');
    }
  });

  it('a long city zone with hyphens stays whole too', () => {
    const cityZone = 'America/Port-au-Prince';
    const cityText = `Jo Signer signed the document (device time zone ${cityZone}, reported by browser)`;

    for (let width = 120; width <= 400; width += 2) {
      const lines = layOut(breakBeforeToKeepTogether(cityText, cityZone, measureWithKonva(style(width))), width);

      expect(
        lines.some((line) => line.includes(cityZone)),
        `width ${width}`,
      ).toBe(true);
    }
  });
});
