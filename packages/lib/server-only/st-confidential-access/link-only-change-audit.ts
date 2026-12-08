import type { DocumentStatus } from '@prisma/client';
import { EnvelopeType } from '@prisma/client';

import { DOCUMENT_AUDIT_LOG_TYPE } from '../../types/document-audit-logs';
import type { ApiRequestMetadata } from '../../universal/extract-request-metadata';
import { type CreateDocumentAuditLogDataResponse, createDocumentAuditLogData } from '../../utils/document-audit-logs';
import { readLinkOnly } from '../../utils/st-link-only';

/**
 * Solid Ten Sign: the audit entry for turning a document's "Confidential: email a download link
 * only" option on or off, or null when the stored choice does not change. Turning it on also
 * starts the recipients' link days again, so it must be written in the same transaction as the
 * change.
 */
export const buildLinkOnlyChangeAuditLog = ({
  envelope,
  storedEmailSettings,
  nextEmailSettings,
  metadata,
}: {
  envelope: { id: string; type: EnvelopeType; status: DocumentStatus };
  storedEmailSettings: unknown;
  nextEmailSettings: unknown;
  metadata?: ApiRequestMetadata;
}): CreateDocumentAuditLogDataResponse | null => {
  if (envelope.type !== EnvelopeType.DOCUMENT || nextEmailSettings === undefined || nextEmailSettings === null) {
    return null;
  }

  const wasEnabled = readLinkOnly(storedEmailSettings) === true;
  const isEnabled = readLinkOnly(nextEmailSettings) === true;

  if (wasEnabled === isEnabled) {
    return null;
  }

  return createDocumentAuditLogData({
    type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_OPTION_UPDATED,
    envelopeId: envelope.id,
    metadata,
    data: { isEnabled, documentStatus: envelope.status },
  });
};
