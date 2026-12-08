import type { DocumentMeta } from '@prisma/client';

import { readLinkOnly } from '../../utils/st-link-only';
import { getDocumentDeliveryForBytes, type TDocumentDelivery } from './document-email-attachments';

/**
 * Solid Ten Sign: "Confidential: email a download link only". When on, no email carries the
 * signed document as an attachment; every completion email (owner, signers, CC, resends) has
 * the download link instead.
 */
export const isCompletedCopyLinkOnly = (documentMeta?: Pick<DocumentMeta, 'emailSettings'> | null) =>
  readLinkOnly(documentMeta?.emailSettings) === true;

/**
 * Always the link when the document is confidential, else attached when the files fit the mail
 * limit (an unknown size counts as too large).
 */
export const planCompletedCopyDelivery = ({
  isLinkOnly,
  totalBytes,
  limitBytes,
}: {
  isLinkOnly: boolean;
  totalBytes: number | null;
  limitBytes?: number;
}): TDocumentDelivery => (isLinkOnly ? 'LINK' : getDocumentDeliveryForBytes(totalBytes, limitBytes));
