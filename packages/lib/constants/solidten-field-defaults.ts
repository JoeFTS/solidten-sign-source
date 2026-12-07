import { FieldType } from '@prisma/client';

export type FieldSizePt = {
  width: number;
  height: number;
};

/**
 * The size, in PDF points, of a field placed with a click in the envelope editor.
 *
 * Upstream used a fixed 90 x 30 screen pixels, so the stored size depended on the
 * zoom (70 x 23 pt at a 1440 px wide window, 88 x 29 pt at 1280 px) and a box covered
 * the lines above and below on a single-spaced 11 pt contract (line pitch about 12.7 pt).
 *
 * One-line types are one 12 pt line plus half a point above and below: about the line
 * pitch of a single-spaced 11 pt document (12.7 pt), so a box on its line leaves the
 * text of the lines above and below uncovered. Signatures get 2 pt more, with a
 * smaller typed signature (`SOLIDTEN_NEW_SIGNATURE_FONT_SIZE`) that fits on one line.
 * Checkbox, radio and file keep the size they had at the usual zoom: their box holds
 * tick boxes or a button rather than one line of text.
 *
 * Widths stay near the old width at the usual zoom (72 pt = 1 inch). A first cut to 58 pt
 * made short values run out of the box and cut dropdown values ("Approved" sealed as
 * "Approv", independent test of 12/6/2026), and the lines of a contract are covered by a
 * box that is too TALL, not by one that is too wide. A dropdown value is always cropped
 * to its box (it has no overflow mode), so a new dropdown is wider.
 */
export const SOLIDTEN_NEW_FIELD_SIZE_PT: Record<FieldType, FieldSizePt> = {
  [FieldType.SIGNATURE]: { width: 72, height: 15 },
  [FieldType.FREE_SIGNATURE]: { width: 72, height: 15 },
  [FieldType.INITIALS]: { width: 72, height: 13 },
  [FieldType.NAME]: { width: 72, height: 13 },
  [FieldType.EMAIL]: { width: 72, height: 13 },
  [FieldType.DATE]: { width: 72, height: 13 },
  [FieldType.TEXT]: { width: 72, height: 13 },
  [FieldType.NUMBER]: { width: 72, height: 13 },
  [FieldType.DROPDOWN]: { width: 100, height: 13 },
  [FieldType.CHECKBOX]: { width: 70, height: 23 },
  [FieldType.RADIO]: { width: 70, height: 23 },
  [FieldType.FILE]: { width: 70, height: 23 },
};

/**
 * Typed-signature size for NEW signature fields. Upstream's 18 is taller than the 15 pt
 * box, so the typed name would spill over the lines above and below, which is what the
 * smaller box is meant to stop. Stored fields keep their value; fields with no stored
 * value still fall back to upstream's 18.
 */
export const SOLIDTEN_NEW_SIGNATURE_FONT_SIZE = 14;

export const FIELD_FONT_SIZE_MIN = 8;
export const FIELD_FONT_SIZE_MAX = 96;

/** The font size from which the Smaller / Larger buttons step by 2 pt instead of 1 pt. */
export const FIELD_FONT_SIZE_COARSE_STEP_FROM = 20;

/** Space kept above and below one line of text when a box grows to fit it. */
export const FIELD_GROW_TO_FIT_PADDING_PT = 0.5;

/**
 * Set on each page image by the PDF viewer: rendered CSS pixels per PDF point. Read
 * by the field drag-and-drop to size new fields in points rather than screen pixels.
 */
export const PDF_PAGE_SCALE_ATTRIBUTE = 'data-page-scale';

/** Page width assumed for a page image without the scale attribute (US Letter). */
export const FALLBACK_PAGE_WIDTH_PT = 612;
