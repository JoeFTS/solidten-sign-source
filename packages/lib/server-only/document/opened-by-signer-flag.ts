import { ReadStatus } from '@prisma/client';

import { env } from '../../utils/env';

/**
 * Solid Ten Sign: with NEXT_PRIVATE_ST_OPENED_BY_SIGNER=true a recipient is marked "opened" only
 * after a person acts on the signing page (or just before their first signing action), never by
 * the page load itself, which mail scanners also trigger. Any other value keeps the upstream
 * rule: the first page load marks "opened".
 *
 * Every caller reads the switch here so the condition lives in one place.
 */
export const isOpenedBySignerEnabled = (): boolean => env('NEXT_PRIVATE_ST_OPENED_BY_SIGNER') === 'true';

/** Whether the signing page should report "opened" from the browser after the first input. */
export const shouldPageReportOpened = (readStatus: ReadStatus): boolean =>
  isOpenedBySignerEnabled() && readStatus !== ReadStatus.OPENED;
