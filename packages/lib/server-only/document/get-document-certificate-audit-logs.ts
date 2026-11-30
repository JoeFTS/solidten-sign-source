import { prisma } from '@documenso/prisma';

import { DOCUMENT_AUDIT_LOG_TYPE, DOCUMENT_EMAIL_TYPE } from '../../types/document-audit-logs';
import { parseDocumentAuditLogData } from '../../utils/document-audit-logs';
import { getLastHandoverAtByRecipient, keepCurrentHolderEvents } from './certificate-current-holder';

export type GetDocumentCertificateAuditLogsOptions = {
  envelopeId: string;
};

export const getDocumentCertificateAuditLogs = async ({ envelopeId }: GetDocumentCertificateAuditLogsOptions) => {
  const rawAuditLogs = await prisma.documentAuditLog.findMany({
    where: {
      envelopeId,
      type: {
        in: [
          DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_COMPLETED,
          DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_REJECTED,
          DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELD_INSERTED,
          DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_OPENED,
          DOCUMENT_AUDIT_LOG_TYPE.EMAIL_SENT,
          DOCUMENT_AUDIT_LOG_TYPE.SMS_SENT,
          DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_SENT,
          // Solid Ten Sign (audit 2, A2-19): the handover boundaries.
          DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_REASSIGNED,
        ],
      },
    },
    // Solid Ten Sign (audit 2, A2-19): a defined order, so each `.find` takes the earliest.
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  const parsedAuditLogs = rawAuditLogs.map((log) => parseDocumentAuditLogData(log));

  // Solid Ten Sign (audit 2, A2-19): only events of the person who holds each request now.
  const auditLogs = keepCurrentHolderEvents(
    parsedAuditLogs.filter((log) => log.type !== DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_REASSIGNED),
    getLastHandoverAtByRecipient(
      parsedAuditLogs.flatMap((log) => (log.type === DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_REASSIGNED ? [log] : [])),
    ),
  );

  const groupedAuditLogs = {
    [DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_COMPLETED]: auditLogs.filter(
      (log) => log.type === DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_COMPLETED,
    ),
    [DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_REJECTED]: auditLogs.filter(
      (log) => log.type === DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_REJECTED,
    ),
    [DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_OPENED]: auditLogs.filter(
      (log) => log.type === DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_OPENED,
    ),
    [DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_SENT]: auditLogs.filter(
      (log) => log.type === DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_SENT,
    ),
    [DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELD_INSERTED]: auditLogs.filter(
      (log) => log.type === DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELD_INSERTED,
    ),
    [DOCUMENT_AUDIT_LOG_TYPE.SMS_SENT]: auditLogs.filter((log) => log.type === DOCUMENT_AUDIT_LOG_TYPE.SMS_SENT),
    [DOCUMENT_AUDIT_LOG_TYPE.EMAIL_SENT]: auditLogs.filter(
      (log) =>
        log.type === DOCUMENT_AUDIT_LOG_TYPE.EMAIL_SENT &&
        log.data.emailType !== DOCUMENT_EMAIL_TYPE.DOCUMENT_COMPLETED,
    ),
  } as const;

  return groupedAuditLogs;
};
