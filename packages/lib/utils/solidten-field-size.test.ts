import { FieldType } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import type { TFieldMetaSchema } from '../types/field-meta';
import { FIELD_META_DEFAULT_VALUES, ZFieldMetaSchema, ZSignatureFieldMeta } from '../types/field-meta';

import {
  getNextFieldFontSize,
  getSolidTenNewFieldMeta,
  getSolidTenNewFieldPercentSize,
  keepFieldOverflowMeta,
  keepSignatureFitMeta,
  planFieldFontSizeStep,
} from './solidten-field-size';

const LETTER = { width: 612, height: 792 };

// Stored meta as the database holds it: the zod defaults (e.g. `overflow`) are not always present.
// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const meta = (value: Record<string, unknown>) => value as TFieldMetaSchema;

// Percent boxes from point boxes on a Letter page.
const box = (xPt: number, yPt: number, widthPt: number, heightPt: number) => ({
  positionX: (xPt / LETTER.width) * 100,
  positionY: (yPt / LETTER.height) * 100,
  width: (widthPt / LETTER.width) * 100,
  height: (heightPt / LETTER.height) * 100,
});

const toPt = (result: { width: number; height: number } | null) => {
  if (!result) {
    throw new Error('Expected a step result');
  }

  return {
    width: (result.width / 100) * LETTER.width,
    height: (result.height / 100) * LETTER.height,
  };
};

describe('getNextFieldFontSize', () => {
  it('steps 1 pt below 20 and 2 pt from 20', () => {
    expect(getNextFieldFontSize(12, 'larger')).toBe(13);
    expect(getNextFieldFontSize(19, 'larger')).toBe(20);
    expect(getNextFieldFontSize(20, 'larger')).toBe(22);
    expect(getNextFieldFontSize(22, 'smaller')).toBe(20);
    expect(getNextFieldFontSize(20, 'smaller')).toBe(19);
    expect(getNextFieldFontSize(21, 'smaller')).toBe(20);
    expect(getNextFieldFontSize(19.5, 'larger')).toBe(20);
  });

  it('stops at 8 and 96', () => {
    expect(getNextFieldFontSize(8, 'smaller')).toBeNull();
    expect(getNextFieldFontSize(96, 'larger')).toBeNull();
    expect(getNextFieldFontSize(95, 'larger')).toBe(96);
    expect(getNextFieldFontSize(8.5, 'smaller')).toBe(8);
  });

  it('does not jump the wrong way from a stored size outside the limits', () => {
    expect(getNextFieldFontSize(6, 'smaller')).toBeNull();
    expect(getNextFieldFontSize(6, 'larger')).toBe(8);
    expect(getNextFieldFontSize(100, 'larger')).toBeNull();
    expect(getNextFieldFontSize(100, 'smaller')).toBe(96);
  });
});

describe('planFieldFontSizeStep', () => {
  it('scales a signature box by the font ratio with the top-left corner fixed', () => {
    const field = {
      type: FieldType.SIGNATURE,
      ...box(100, 400, 60, 16),
      fieldMeta: meta({ type: 'signature', fontSize: 14 }),
    };

    const result = planFieldFontSizeStep(field, 'larger', LETTER);

    expect(result?.fieldMeta.fontSize).toBe(15);
    expect(toPt(result).width).toBeCloseTo((60 * 15) / 14, 6);
    expect(toPt(result).height).toBeCloseTo((16 * 15) / 14, 6);
  });

  it('starts a signature with no stored font size from the drawn default of 18', () => {
    const field = { type: FieldType.SIGNATURE, ...box(100, 400, 72, 24), fieldMeta: undefined };

    const result = planFieldFontSizeStep(field, 'smaller', LETTER);

    expect(result?.fieldMeta).toEqual({ type: 'signature', fontSize: 17 });
    expect(toPt(result).height).toBeCloseTo((24 * 17) / 18, 6);
  });

  it('refuses to scale a signature past the page edge or below the editor minimum', () => {
    const atRightEdge = {
      type: FieldType.SIGNATURE,
      ...box(612 - 60, 400, 60, 16),
      fieldMeta: meta({ type: 'signature', fontSize: 14 }),
    };
    const atMinimum = {
      type: FieldType.SIGNATURE,
      ...box(100, 400, 36, 12),
      fieldMeta: meta({ type: 'signature', fontSize: 14 }),
    };

    expect(planFieldFontSizeStep(atRightEdge, 'larger', LETTER)).toBeNull();
    expect(planFieldFontSizeStep(atRightEdge, 'smaller', LETTER)).not.toBeNull();
    expect(planFieldFontSizeStep(atMinimum, 'smaller', LETTER)).toBeNull();
    expect(planFieldFontSizeStep(atMinimum, 'larger', LETTER)).not.toBeNull();
  });

  it('grows a text box to fit one line and never shrinks it', () => {
    const field = {
      type: FieldType.TEXT,
      ...box(100, 400, 58, 13),
      fieldMeta: meta({ type: 'text', fontSize: 12 }),
    };

    const larger = planFieldFontSizeStep(field, 'larger', LETTER);

    expect(larger?.fieldMeta.fontSize).toBe(13);
    expect(toPt(larger).height).toBeCloseTo(14, 6);
    expect(larger?.width).toBe(field.width);

    const smaller = planFieldFontSizeStep(field, 'smaller', LETTER);

    expect(smaller?.fieldMeta.fontSize).toBe(11);
    expect(smaller?.height).toBe(field.height);
  });

  it('leaves a tall text box alone and uses the stored line height', () => {
    const tall = { type: FieldType.NAME, ...box(100, 400, 58, 40), fieldMeta: meta({ type: 'name', fontSize: 12 }) };

    expect(planFieldFontSizeStep(tall, 'larger', LETTER)?.height).toBe(tall.height);

    const spaced = {
      type: FieldType.TEXT,
      ...box(100, 400, 58, 14),
      fieldMeta: meta({ type: 'text', fontSize: 12, lineHeight: 2 }),
    };

    expect(toPt(planFieldFontSizeStep(spaced, 'larger', LETTER)).height).toBeCloseTo(13 * 2 + 1, 6);
  });

  it('refuses a text box that cannot grow inside the page', () => {
    const atBottom = {
      type: FieldType.DATE,
      ...box(100, 792 - 13, 58, 13),
      fieldMeta: meta({ type: 'date', fontSize: 12 }),
    };

    expect(planFieldFontSizeStep(atBottom, 'larger', LETTER)).toBeNull();
    expect(planFieldFontSizeStep(atBottom, 'smaller', LETTER)?.fieldMeta.fontSize).toBe(11);
  });

  it('does nothing for checkbox, radio and file fields, and at the font limits', () => {
    for (const type of [FieldType.CHECKBOX, FieldType.RADIO, FieldType.FILE]) {
      expect(
        planFieldFontSizeStep({ type, ...box(100, 400, 70, 23), fieldMeta: undefined }, 'larger', LETTER),
      ).toBeNull();
    }

    const atMax = { type: FieldType.TEXT, ...box(0, 0, 400, 200), fieldMeta: meta({ type: 'text', fontSize: 96 }) };

    expect(planFieldFontSizeStep(atMax, 'larger', LETTER)).toBeNull();
  });

  it('keeps the other stored field meta', () => {
    const field = {
      type: FieldType.TEXT,
      ...box(100, 400, 58, 14),
      fieldMeta: meta({ type: 'text', fontSize: 12, label: 'Company', required: true }),
    };

    expect(planFieldFontSizeStep(field, 'smaller', LETTER)?.fieldMeta).toEqual({
      type: 'text',
      fontSize: 11,
      label: 'Company',
      required: true,
    });
  });
});

describe('new field defaults', () => {
  it('gives a one-line field one line of 12 pt and a signature a typed size that fits its box', () => {
    const text = getSolidTenNewFieldPercentSize(FieldType.DATE, LETTER);
    const signature = getSolidTenNewFieldPercentSize(FieldType.SIGNATURE, LETTER);
    const signatureMeta = getSolidTenNewFieldMeta(FieldType.SIGNATURE);

    expect((text.height / 100) * LETTER.height).toBeCloseTo(13, 6);
    expect(signatureMeta?.fontSize).toBeLessThanOrEqual((signature.height / 100) * LETTER.height - 1);
    expect(getSolidTenNewFieldMeta(FieldType.TEXT)?.fontSize).toBe(12);
  });
});

describe('overflow of new one-line fields', () => {
  it('lets a new name or text run on past its box and keeps that through a side panel edit', () => {
    expect(getSolidTenNewFieldMeta(FieldType.NAME)?.overflow).toBe('auto');
    expect(getSolidTenNewFieldMeta(FieldType.TEXT)?.overflow).toBe('auto');
    expect(getSolidTenNewFieldMeta(FieldType.CHECKBOX)?.overflow).toBeUndefined();

    const stored = meta({ type: 'name', fontSize: 12, overflow: 'auto' });

    expect(keepFieldOverflowMeta(stored, { type: 'name', fontSize: 13 })).toEqual({
      type: 'name',
      fontSize: 13,
      overflow: 'auto',
    });
    expect(keepFieldOverflowMeta(stored, { type: 'name', overflow: 'crop' })).toEqual({
      type: 'name',
      overflow: 'crop',
    });
    expect(keepFieldOverflowMeta(meta({ type: 'name' }), { type: 'name', fontSize: 13 })).toEqual({
      type: 'name',
      fontSize: 13,
    });
  });
});

describe('box fit of new signature fields', () => {
  it('marks a new signature field, and no other type', () => {
    const signatureMeta = getSolidTenNewFieldMeta(FieldType.SIGNATURE);

    expect(signatureMeta?.type === 'signature' && signatureMeta.stSignatureFit).toBe('box');
    expect(getSolidTenNewFieldMeta(FieldType.NAME)).not.toHaveProperty('stSignatureFit');
    expect(getSolidTenNewFieldMeta(FieldType.FREE_SIGNATURE)).toBeUndefined();
  });

  it('does not change the shared upstream defaults', () => {
    getSolidTenNewFieldMeta(FieldType.SIGNATURE);

    expect(FIELD_META_DEFAULT_VALUES[FieldType.SIGNATURE]).not.toHaveProperty('stSignatureFit');
  });

  it('survives the zod schemas used by save, autosave, duplicate and template use', () => {
    const stored = getSolidTenNewFieldMeta(FieldType.SIGNATURE);

    expect(ZFieldMetaSchema.parse(stored)).toMatchObject({ type: 'signature', stSignatureFit: 'box' });
    expect(ZSignatureFieldMeta.parse({ type: 'signature', stSignatureFit: 'box' }).stSignatureFit).toBe('box');
    expect(ZSignatureFieldMeta.parse({ type: 'signature' })).not.toHaveProperty('stSignatureFit');
  });

  it('keeps the marker through a side panel edit and a size step', () => {
    const stored = meta({ type: 'signature', fontSize: 14, overflow: 'auto', stSignatureFit: 'box' });

    expect(keepSignatureFitMeta(stored, { type: 'signature', fontSize: 16, overflow: 'auto' })).toEqual({
      type: 'signature',
      fontSize: 16,
      overflow: 'auto',
      stSignatureFit: 'box',
    });
    expect(
      keepSignatureFitMeta(meta({ type: 'signature', fontSize: 14 }), { type: 'signature', fontSize: 16 }),
    ).toEqual({
      type: 'signature',
      fontSize: 16,
    });
    expect(keepSignatureFitMeta(stored, { type: 'name', fontSize: 12 })).toEqual({ type: 'name', fontSize: 12 });

    const step = planFieldFontSizeStep(
      { type: FieldType.SIGNATURE, ...box(100, 100, 72, 15), fieldMeta: stored },
      'larger',
      LETTER,
    );

    expect(step?.fieldMeta).toMatchObject({ stSignatureFit: 'box', fontSize: 15 });
  });
});
