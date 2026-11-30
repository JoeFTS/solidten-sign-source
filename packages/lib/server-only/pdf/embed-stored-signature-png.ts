import type { PDFDocument, PDFImage } from '@cantoo/pdf-lib';

import { checkSignatureImageDataUrl } from '../../utils/signer-input-limits';

/**
 * Solid Ten Sign (audit 2, A2-41 review): embeds a stored signature image for the version-1 seal,
 * or returns null when it must not or cannot be drawn: out of bounds or not a PNG (header check,
 * no decode), or a PNG whose image data pdf-lib cannot read (a valid header with bad IDAT data
 * makes `embedPng` throw). The caller then draws its fallback, so one bad stored value cannot
 * fail the seal for good. The V2 renderer does the same with loadStoredSignatureImage.
 */
export const embedStoredSignaturePng = async (
  pdf: PDFDocument,
  value: string | null | undefined,
): Promise<PDFImage | null> => {
  if (!value || !checkSignatureImageDataUrl(value).ok) {
    return null;
  }

  try {
    const image = await pdf.embedPng(value);

    return image.width > 0 && image.height > 0 ? image : null;
  } catch {
    return null;
  }
};
