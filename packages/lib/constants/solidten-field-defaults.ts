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

/**
 * A drawn signature, or an uploaded one with a transparent background, is drawn larger than its
 * box, so a small box can sit on a signature line and the signature still reads like one written
 * on that line. Opaque images (photos, scans, JPGs) keep upstream's fit inside the box.
 *
 * The signature pad stores its whole canvas (about 920 x 400 px) with the ink in about half of
 * its height; fitting that whole canvas into a 72 x 15 pt box sealed a drawn signature about
 * 25 x 7 pt. The renderer trims the empty margin and fits the ink into this many times the box's
 * height and width, its bottom on the box's bottom edge, so it grows up into the space above the
 * line and never down over the printed name.
 *
 * Height 2.2: 33 pt on a 15 pt box, the height of a signature written above a line of 11 pt
 * text; 2.5 (37.5 pt) reached a heading set 46 pt above the line. Width 2 (144 pt on a 72 pt
 * box): the height limit, not the width, sets the size of all but very flat signatures.
 */
export const SOLIDTEN_SIGNATURE_IMAGE_HEIGHT_SCALE = 2.2;
export const SOLIDTEN_SIGNATURE_IMAGE_WIDTH_SCALE = 2;

/**
 * Absolute caps, in points, on the enlarged ink, so a large box does not draw a huge signature:
 * relative scales alone sealed an 88 x 29 pt box (upstream's old default size) at 177 x 42 pt and
 * a 300 x 50 pt box at 468 x 110 pt, over five lines of text (independent test of 12/8/2026).
 * 36 pt is half an inch, just above the 33 pt of a new 15 pt box. A box large enough that
 * upstream's fit draws the signature larger than this keeps upstream's fit.
 */
export const SOLIDTEN_SIGNATURE_IMAGE_MAX_HEIGHT_PT = 36;
export const SOLIDTEN_SIGNATURE_IMAGE_MAX_WIDTH_PT = 180;

/**
 * The trimmed ink is never drawn more than this many times larger than the whole stored image
 * would be in the same area, so a dot or a tiny scribble is not blown up into a blot.
 */
export const SOLIDTEN_SIGNATURE_INK_MAX_ZOOM = 3;

/**
 * An image counts as having a transparent background when at least this share of the pixels in
 * its outer band (this share of the width at the left and right, of the height at the top and
 * bottom) are fully transparent. A pad drawing keeps 60 px or more of empty pad around the ink,
 * so its band is fully transparent unless a stroke runs off the pad; 10% leaves room for that.
 * A JPG, a photo or an opaque PNG has no transparent pixel at all.
 */
export const SOLIDTEN_SIGNATURE_TRANSPARENT_BORDER_BAND = 0.04;
export const SOLIDTEN_SIGNATURE_TRANSPARENT_BORDER_SHARE = 0.9;

/**
 * An image whose non-transparent pixels fill more than this share of their own box is a block,
 * not strokes: it keeps upstream's fit. This catches an opaque photo the upload pad letterboxed
 * or shrank onto its transparent canvas, whose border is transparent. Pen strokes fill well under
 * a third of their box.
 */
export const SOLIDTEN_SIGNATURE_MAX_INK_SHARE = 0.6;

/**
 * An image whose ink includes more than this share of opaque light pixels (alpha and every
 * channel at least 200) carries paper, not just strokes: it keeps upstream's fit. Pen strokes in
 * the pad colours have none; 5% allows a few light pixels from resampling.
 */
export const SOLIDTEN_SIGNATURE_MAX_PAPER_SHARE = 0.05;

/**
 * Box fit (signature fields marked `stSignatureFit: 'box'`): the sender sizes the box to the
 * contract line, and the signature is drawn inside it, never past it.
 *
 * A drawn signature's trimmed ink is fitted inside the box less this padding on each side,
 * aspect ratio kept, centred across the box, its bottom on the padded bottom edge so it sits
 * on the line. Half a point keeps the strokes' anti-aliased edges inside the box.
 */
export const SOLIDTEN_SIGNATURE_BOX_FIT_PADDING_PT = 0.5;

/**
 * Box fit: a typed signature's font shrinks until the name fits the box's width and height,
 * never above the field's font size and never below this size. A name too long for the box
 * even at this size runs on past the right side of the box on its line, as before.
 */
export const SOLIDTEN_SIGNATURE_BOX_FIT_MIN_FONT_SIZE = 6;
