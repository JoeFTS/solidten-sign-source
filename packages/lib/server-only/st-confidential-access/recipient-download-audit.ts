import { prisma } from '@documenso/prisma';
import { DocumentStatus } from '@prisma/client';

import { DOCUMENT_AUDIT_LOG_TYPE } from '../../types/document-audit-logs';
import type { RequestMetadata } from '../../universal/extract-request-metadata';
import { createDocumentAuditLogData } from '../../utils/document-audit-logs';

const DOWNLOAD_AUDIT_WINDOW_MS = 60 * 1000;

export type RecipientFileFetch = {
  token: string;
  envelopeItemId: string;
  /** What the route asked for: the signed file, the original upload, or the current state of it. */
  requested: 'signed' | 'original' | 'current';
  isDownload: boolean;
  requestMetadata: RequestMetadata;
};

/**
 * Writes DOCUMENT_DOWNLOADED_BY_RECIPIENT for a document file served through a recipient link.
 *
 * The download button always counts. The page's own viewer counts only once the document is
 * completed: while it is being signed, opening it is already recorded as "opened" and "viewed".
 * Fetches of the same file in the same way by the same recipient within one minute are one entry.
 * Returns the id of the entry written, or null when none was.
 */
export const logRecipientFileFetch = async ({
  token,
  envelopeItemId,
  requested,
  isDownload,
  requestMetadata,
}: RecipientFileFetch) => {
  const recipient = await prisma.recipient.findFirst({
    where: { token, envelope: { envelopeItems: { some: { id: envelopeItemId } } } },
    select: {
      id: true,
      name: true,
      email: true,
      envelopeId: true,
      envelope: {
        select: {
          status: true,
          envelopeItems: { where: { id: envelopeItemId }, select: { title: true } },
        },
      },
    },
  });

  const envelopeItem = recipient?.envelope.envelopeItems[0];

  if (!recipient || !envelopeItem) {
    return null;
  }

  const isCompleted = recipient.envelope.status === DocumentStatus.COMPLETED;

  if (!isDownload && !isCompleted) {
    return null;
  }

  const version = requested === 'original' || !isCompleted ? 'original' : 'signed';

  const auditData = createDocumentAuditLogData({
    type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_DOWNLOADED_BY_RECIPIENT,
    envelopeId: recipient.envelopeId,
    user: { email: recipient.email, name: recipient.name },
    requestMetadata,
    data: {
      recipientId: recipient.id,
      recipientName: recipient.name,
      recipientEmail: recipient.email,
      envelopeItemId,
      envelopeItemTitle: envelopeItem.title,
      version,
      isDownload,
    },
  });

  const lockKey = `st-download-audit|${recipient.id}|${envelopeItemId}|${version}|${isDownload}`;

  // One transaction: the lock makes parallel fetches (range requests) wait for each other, the
  // check looks back a full minute, and no entry is skipped because an earlier write failed.
  return await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

    const recent = await tx.documentAuditLog.findFirst({
      where: {
        envelopeId: recipient.envelopeId,
        type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_DOWNLOADED_BY_RECIPIENT,
        createdAt: { gt: new Date(Date.now() - DOWNLOAD_AUDIT_WINDOW_MS) },
        AND: [
          { data: { path: ['recipientId'], equals: recipient.id } },
          { data: { path: ['envelopeItemId'], equals: envelopeItemId } },
          { data: { path: ['version'], equals: version } },
          { data: { path: ['isDownload'], equals: isDownload } },
        ],
      },
      select: { id: true },
    });

    if (recent) {
      return null;
    }

    const created = await tx.documentAuditLog.create({ data: auditData, select: { id: true } });

    return created.id;
  });
};
