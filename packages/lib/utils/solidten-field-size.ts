import { FieldType } from '@prisma/client';

import { DEFAULT_SIGNATURE_TEXT_FONT_SIZE, DEFAULT_STANDARD_FONT_SIZE } from '../constants/pdf';
import {
  FIELD_FONT_SIZE_COARSE_STEP_FROM,
  FIELD_FONT_SIZE_MAX,
  FIELD_FONT_SIZE_MIN,
  FIELD_GROW_TO_FIT_PADDING_PT,
  type FieldSizePt,
  SOLIDTEN_NEW_FIELD_SIZE_PT,
  SOLIDTEN_NEW_SIGNATURE_FONT_SIZE,
} from '../constants/solidten-field-defaults';
import type { GenericTextFieldTypeMetas, TFieldMetaSchema } from '../types/field-meta';
import { FIELD_DEFAULT_LINE_HEIGHT, FIELD_META_DEFAULT_VALUES, resolveFieldFontSize } from '../types/field-meta';
import { MIN_FIELD_HEIGHT_PX, MIN_FIELD_WIDTH_PX } from '../universal/field-renderer/field-renderer';
import type { PercentageBox, Size } from './geometry';

export type FieldFontSizeDirection = 'smaller' | 'larger';

/**
 * The types whose font size is one line of text the signer reads. Checkbox and radio
 * use the font size for their tick boxes and stack several rows in one box, and a file
 * field is a button; their font size stays in the side panel only.
 */
const ONE_LINE_TEXT_TYPES = new Set<FieldType>([
  FieldType.SIGNATURE,
  FieldType.INITIALS,
  FieldType.NAME,
  FieldType.EMAIL,
  FieldType.DATE,
  FieldType.TEXT,
  FieldType.NUMBER,
  FieldType.DROPDOWN,
]);

const FIELD_META_TYPE_BY_FIELD_TYPE: Partial<Record<FieldType, string>> = {
  [FieldType.SIGNATURE]: 'signature',
  [FieldType.INITIALS]: 'initials',
  [FieldType.NAME]: 'name',
  [FieldType.EMAIL]: 'email',
  [FieldType.DATE]: 'date',
  [FieldType.TEXT]: 'text',
  [FieldType.NUMBER]: 'number',
  [FieldType.DROPDOWN]: 'dropdown',
};

// Comparisons in points; a thousandth of a point is far below anything visible.
const EPSILON_PT = 0.001;

export type FieldForSizeStep = {
  type: FieldType;
  positionX: number;
  positionY: number;
  width: number;
  height: number;
  fieldMeta?: TFieldMetaSchema | null;
};

export type FieldSizeStepResult = {
  fieldMeta: NonNullable<TFieldMetaSchema>;
  width: number;
  height: number;
};

export const isFieldFontSizeAdjustable = (type: FieldType) => ONE_LINE_TEXT_TYPES.has(type);

/**
 * The font size the renderers draw a field at, so a field with no stored value starts
 * from what the signer and the sealed PDF already show.
 */
export const resolveDrawnFieldFontSize = (type: FieldType, fieldMeta?: TFieldMetaSchema | null): number => {
  if (type === FieldType.SIGNATURE) {
    return fieldMeta?.fontSize || DEFAULT_SIGNATURE_TEXT_FONT_SIZE;
  }

  if (type === FieldType.DROPDOWN) {
    return fieldMeta?.fontSize || DEFAULT_STANDARD_FONT_SIZE;
  }

  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return resolveFieldFontSize(fieldMeta as GenericTextFieldTypeMetas | undefined);
};

/**
 * One step: 1 pt below 20, 2 pt from 20 up. Returns null at the 8 / 96 limits.
 */
export const getNextFieldFontSize = (current: number, direction: FieldFontSizeDirection): number | null => {
  const next =
    direction === 'larger'
      ? current < FIELD_FONT_SIZE_COARSE_STEP_FROM
        ? Math.min(current + 1, FIELD_FONT_SIZE_COARSE_STEP_FROM)
        : current + 2
      : current > FIELD_FONT_SIZE_COARSE_STEP_FROM
        ? Math.max(current - 2, FIELD_FONT_SIZE_COARSE_STEP_FROM)
        : current - 1;

  const clamped = Math.min(Math.max(next, FIELD_FONT_SIZE_MIN), FIELD_FONT_SIZE_MAX);

  // A stored size outside the limits (imported or old data) must not jump the wrong way.
  const isWrongWay = direction === 'larger' ? clamped <= current : clamped >= current;

  return isWrongWay ? null : clamped;
};

const getLineHeight = (fieldMeta?: TFieldMetaSchema | null) => {
  if (fieldMeta && 'lineHeight' in fieldMeta && typeof fieldMeta.lineHeight === 'number') {
    return fieldMeta.lineHeight;
  }

  return FIELD_DEFAULT_LINE_HEIGHT;
};

/**
 * What one Smaller / Larger press does to one field, or null when it does nothing:
 * a type without a text size, a font limit, a signature that would leave the page or
 * drop below the editor's minimum, or a text box that cannot grow inside the page.
 *
 * A signature scales its box by the font ratio (a drawn signature is an image that
 * fills the box, so the box is its size). Other types grow the box height when one
 * line no longer fits and never shrink it. The top-left corner stays put.
 */
export const planFieldFontSizeStep = (
  field: FieldForSizeStep,
  direction: FieldFontSizeDirection,
  page: Size,
): FieldSizeStepResult | null => {
  if (!isFieldFontSizeAdjustable(field.type)) {
    return null;
  }

  const current = resolveDrawnFieldFontSize(field.type, field.fieldMeta);
  const next = getNextFieldFontSize(current, direction);

  if (next === null) {
    return null;
  }

  const xPt = (field.positionX / 100) * page.width;
  const yPt = (field.positionY / 100) * page.height;
  const widthPt = (field.width / 100) * page.width;
  const heightPt = (field.height / 100) * page.height;

  let nextWidthPt = widthPt;
  let nextHeightPt = heightPt;

  if (field.type === FieldType.SIGNATURE) {
    const ratio = next / current;

    nextWidthPt = widthPt * ratio;
    nextHeightPt = heightPt * ratio;

    const isBelowMinimum =
      nextWidthPt < MIN_FIELD_WIDTH_PX - EPSILON_PT || nextHeightPt < MIN_FIELD_HEIGHT_PX - EPSILON_PT;

    if (direction === 'smaller' && isBelowMinimum) {
      return null;
    }
  } else if (direction === 'larger') {
    const oneLineHeightPt = next * getLineHeight(field.fieldMeta) + FIELD_GROW_TO_FIT_PADDING_PT * 2;

    nextHeightPt = Math.max(heightPt, oneLineHeightPt);
  }

  const isOutsidePage = xPt + nextWidthPt > page.width + EPSILON_PT || yPt + nextHeightPt > page.height + EPSILON_PT;

  if (direction === 'larger' && isOutsidePage) {
    return null;
  }

  const baseMeta = field.fieldMeta ?? { type: FIELD_META_TYPE_BY_FIELD_TYPE[field.type] };

  return {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    fieldMeta: { ...baseMeta, fontSize: next } as NonNullable<TFieldMetaSchema>,
    width: nextWidthPt === widthPt ? field.width : (nextWidthPt / page.width) * 100,
    height: nextHeightPt === heightPt ? field.height : (nextHeightPt / page.height) * 100,
  };
};

/**
 * A new box has room for about 60 pt of text, so a signer's full name is often wider.
 * With upstream's `crop` these types wrap and drop the second line ("Carl Grifka"
 * would seal as "Carl"); `auto` lets one line run on past the box, as date and email
 * fields already do.
 */
const NEW_FIELD_AUTO_OVERFLOW_TYPES = new Set<FieldType>([
  FieldType.NAME,
  FieldType.INITIALS,
  FieldType.TEXT,
  FieldType.NUMBER,
]);

/**
 * The field meta for a newly placed field: upstream's defaults, with the smaller typed
 * signature that fits the smaller signature box and `auto` overflow for the types above.
 */
export const getSolidTenNewFieldMeta = (type: FieldType): TFieldMetaSchema => {
  const fieldMeta = structuredClone(FIELD_META_DEFAULT_VALUES[type]);

  if (fieldMeta?.type === 'signature') {
    fieldMeta.fontSize = SOLIDTEN_NEW_SIGNATURE_FONT_SIZE;
    // The signature is fitted inside the box the sender placed (see ZSolidTenSignatureFit).
    fieldMeta.stSignatureFit = 'box';
  }

  if (fieldMeta && NEW_FIELD_AUTO_OVERFLOW_TYPES.has(type)) {
    fieldMeta.overflow = 'auto';
  }

  return fieldMeta;
};

/**
 * The side panel forms of name, initials, text and number have no overflow setting
 * and send their values without it, which would drop the `auto` a new field starts
 * with. Keeps the stored overflow when the form's values do not mention it.
 */
export const keepFieldOverflowMeta = <T>(previous: TFieldMetaSchema | null | undefined, next: T): T => {
  if (!previous?.overflow || !next || typeof next !== 'object' || 'overflow' in next) {
    return next;
  }

  return { ...next, overflow: previous.overflow };
};

/**
 * The signature side panel form sends only its own values (font size, overflow), which would
 * drop the box-fit marker a new signature field starts with. Keeps the stored marker when the
 * next meta is still a signature meta and does not mention it.
 */
export const keepSignatureFitMeta = <T>(previous: TFieldMetaSchema | null | undefined, next: T): T => {
  if (
    previous?.type !== 'signature' ||
    !previous.stSignatureFit ||
    !next ||
    typeof next !== 'object' ||
    !('type' in next) ||
    next.type !== 'signature' ||
    'stSignatureFit' in next
  ) {
    return next;
  }

  return { ...next, stSignatureFit: previous.stSignatureFit };
};

/**
 * A new field's size as a percentage box of the page, from its size in points.
 */
export const getSolidTenNewFieldPercentSize = (
  type: FieldType,
  page: Size,
): Pick<PercentageBox, 'width' | 'height'> => {
  const size = SOLIDTEN_NEW_FIELD_SIZE_PT[type];

  return {
    width: (size.width / page.width) * 100,
    height: (size.height / page.height) * 100,
  };
};

/**
 * A new field's size in screen pixels on a page drawn at `pageScale` CSS pixels per point.
 */
export const getSolidTenNewFieldPixelSize = (type: FieldType, pageScale: number): FieldSizePt => {
  const size = SOLIDTEN_NEW_FIELD_SIZE_PT[type];

  return { width: size.width * pageScale, height: size.height * pageScale };
};
