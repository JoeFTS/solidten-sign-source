import { PDF_VIEWER_PAGE_SELECTOR } from '@documenso/lib/constants/pdf-viewer';
import { FALLBACK_PAGE_WIDTH_PT, PDF_PAGE_SCALE_ATTRIBUTE } from '@documenso/lib/constants/solidten-field-defaults';
import { getSolidTenNewFieldPixelSize } from '@documenso/lib/utils/solidten-field-size';
import type { FieldType } from '@prisma/client';

/**
 * The on-screen size of a field about to be placed, so the ghost under the pointer
 * and the stored field have the same size in PDF points at every zoom. Uses the page
 * under the pointer, else the first page (pages can differ in size).
 */
export const getNewFieldBoundsPx = (type: FieldType, $page: Element | null) => {
  const $target = $page ?? document.querySelector(PDF_VIEWER_PAGE_SELECTOR);

  return getSolidTenNewFieldPixelSize(type, getPageScale($target));
};

const getPageScale = ($page: Element | null) => {
  const scale = Number($page?.getAttribute(PDF_PAGE_SCALE_ATTRIBUTE));

  if (Number.isFinite(scale) && scale > 0) {
    return scale;
  }

  const width = $page?.getBoundingClientRect().width ?? 0;

  return width > 0 ? width / FALLBACK_PAGE_WIDTH_PT : 1;
};
