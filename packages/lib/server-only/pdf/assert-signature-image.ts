import { PDFDocument } from '@cantoo/pdf-lib';
import { Image as SkiaImage } from '@documenso/skia-canvas';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { checkSignatureImageDataUrl, type TLimitCheck } from '../../utils/signer-input-limits';

/**
 * Solid Ten Sign (audit 2, A2-2/A2-41): checks a signature image the way the seal will read it.
 * First the header (PNG, bytes, pixel size, without decoding), then one decode with the same
 * decoder the certificate uses. The pixel limit is checked first, so the decode is small.
 *
 * Solid Ten Sign (audit 2, A2-41 review): Skia reads only the header here and leaves the pixels
 * for later, so a PNG with a valid header and bad image data passed. The image is now also read
 * in full with pdf-lib, the decoder of the version-1 seal (embedStoredSignaturePng).
 */
export const checkSignatureImageDecodes = async (value: string): Promise<TLimitCheck> => {
  const header = checkSignatureImageDataUrl(value);

  if (!header.ok) {
    return header;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    const image = new SkiaImage(value) as unknown as { width: number; height: number };

    if (!image.width || !image.height) {
      return { ok: false, reason: 'has an image that is not a valid PNG.' };
    }
  } catch {
    return { ok: false, reason: 'has an image that is not a valid PNG.' };
  }

  try {
    const pdf = await PDFDocument.create();
    const image = await pdf.embedPng(value);

    if (!image.width || !image.height) {
      return { ok: false, reason: 'has an image that is not a valid PNG.' };
    }
  } catch {
    return { ok: false, reason: 'has an image that is not a valid PNG.' };
  }

  return { ok: true };
};

/** Refuses (400) a signature image the seal could not draw. `fieldName` starts the message. */
export const assertSignatureImageDecodes = async (value: string, fieldName: string) => {
  const check = await checkSignatureImageDecodes(value);

  if (!check.ok) {
    const message = `${fieldName} ${check.reason}`;

    throw new AppError(AppErrorCode.INVALID_BODY, { message, userMessage: message, statusCode: 400 });
  }
};

/**
 * Solid Ten Sign (audit 2, A2-2/A2-41): loads a stored signature image for drawing, or returns
 * null when it is out of bounds or does not decode, so one bad stored value cannot stop the
 * process (huge pixels) or fail the seal for good (undecodable). The caller draws a fallback.
 */
export const loadStoredSignatureImage = (value: string): HTMLImageElement | null => {
  if (!checkSignatureImageDataUrl(value).ok) {
    return null;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    const image = new SkiaImage(value) as unknown as HTMLImageElement;

    return image.width && image.height ? image : null;
  } catch {
    return null;
  }
};
