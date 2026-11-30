import { describe, expect, it, vi } from 'vitest';

// Solid Ten Sign (audit 2, A2-19): after a handover the certificate must show the new person's
// Sent and Viewed times, not the previous person's.

const t = (minute: number) => new Date(Date.UTC(2026, 10, 24, 9, minute));

// Returned out of time order on purpose: the query must order them itself.
const rows = [
  { id: 'e', type: 'DOCUMENT_OPENED', createdAt: t(30), data: { recipientId: 1 } },
  { id: 'b', type: 'DOCUMENT_OPENED', createdAt: t(5), data: { recipientId: 1 } },
  { id: 'a', type: 'EMAIL_SENT', createdAt: t(0), data: { recipientId: 1, emailType: 'SIGNING_REQUEST' } },
  { id: 'c', type: 'RECIPIENT_REASSIGNED', createdAt: t(10), data: { recipientId: 1 } },
  { id: 'd', type: 'EMAIL_SENT', createdAt: t(11), data: { recipientId: 1, emailType: 'SIGNING_REQUEST' } },
  { id: 'f', type: 'DOCUMENT_OPENED', createdAt: t(2), data: { recipientId: 2 } },
  { id: 'g', type: 'DOCUMENT_RECIPIENT_COMPLETED', createdAt: t(40), data: { recipientId: 1 } },
];

vi.mock('@documenso/prisma', () => ({
  prisma: {
    documentAuditLog: {
      findMany: async ({ orderBy }: { orderBy?: unknown }) =>
        orderBy ? [...rows].sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime()) : rows,
    },
  },
}));

vi.mock('../../utils/document-audit-logs', () => ({
  parseDocumentAuditLogData: (log: unknown) => log,
}));

const { getDocumentCertificateAuditLogs } = await import('./get-document-certificate-audit-logs');

describe('getDocumentCertificateAuditLogs (A2-19)', () => {
  it('takes Sent and Viewed of the person who holds the request after the handover', async () => {
    const logs = await getDocumentCertificateAuditLogs({ envelopeId: 'env_1' });

    const sent = logs.EMAIL_SENT.find((log) => log.data.recipientId === 1);
    const opened = logs.DOCUMENT_OPENED.find((log) => log.data.recipientId === 1);

    expect(sent?.createdAt).toEqual(t(11));
    expect(opened?.createdAt).toEqual(t(30));
  });

  it('keeps the events of a recipient with no handover and the completion of the new holder', async () => {
    const logs = await getDocumentCertificateAuditLogs({ envelopeId: 'env_1' });

    expect(logs.DOCUMENT_OPENED.find((log) => log.data.recipientId === 2)?.createdAt).toEqual(t(2));
    expect(logs.DOCUMENT_RECIPIENT_COMPLETED).toHaveLength(1);
  });
});
