import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import type { JobRunIO } from '@documenso/lib/jobs/client/_internal/job';
import { run as runRecipientExpired } from '@documenso/lib/jobs/definitions/internal/process-recipient-expired.handler';
import {
  RESEND_COMPLETED_COPY_IN_PROGRESS_MESSAGE,
  RESEND_COMPLETED_COPY_QUOTA_ACTION,
  resendCompletedCopy,
} from '@documenso/lib/server-only/document/resend-completed-copy';
import { DOCUMENT_AUDIT_LOG_TYPE } from '@documenso/lib/types/document-audit-logs';
import type { ApiRequestMetadata } from '@documenso/lib/universal/extract-request-metadata';
import { prisma } from '@documenso/prisma';
import { SendStatus } from '@documenso/prisma/client';
import { seedCompletedDocument, seedPendingDocumentWithFullFields } from '@documenso/prisma/seed/documents';
import { seedUser } from '@documenso/prisma/seed/users';
import { expect, test } from '@playwright/test';

import { apiSignin, WEBAPP_ORIGIN_HEADERS } from '../fixtures/authentication';

/**
 * Solid Ten Sign: regression tests for the audit 2 fixes of builder b7 (11/24). Database only:
 * each test calls the server code or the job handler directly. Each test names its finding.
 */

test.describe.configure({ mode: 'serial' });

/** A job run that runs each task once, like a first run with no cached results. */
const fakeIo = () =>
  ({
    runTask: async <T>(_name: string, task: () => Promise<T>) => await task(),
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, log: () => {} },
  }) as unknown as JobRunIO;

const seedSigner = async () => {
  const { user, team } = await seedUser();
  const signer = (await seedUser()).user;

  const { document, recipients } = await seedPendingDocumentWithFullFields({
    owner: user,
    teamId: team.id,
    recipients: [signer],
    recipientsCreateOptions: [{ sendStatus: SendStatus.SENT }],
    fields: [],
    updateDocumentOptions: { internalVersion: 2 },
  });

  return { user, team, document, recipient: recipients[0] };
};

const expiredEntries = async (envelopeId: string, recipientId: number) =>
  await prisma.documentAuditLog.findMany({
    where: {
      envelopeId,
      type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_EXPIRED,
      data: { path: ['recipientId'], equals: recipientId },
    },
  });

const expiryMails = async (recipientId: number) =>
  await prisma.backgroundJob.count({
    where: {
      jobId: { in: ['send.owner.recipient.expired.email', 'send.solidten.notice.email'] },
      payload: { path: ['recipientId'], equals: recipientId },
    },
  });

test('[A2-31]: an expiry job queued before the sender renewed the deadline writes and sends nothing', async () => {
  const { document, recipient } = await seedSigner();

  // The deadline passed and the sweep queued the job ...
  await prisma.recipient.update({ where: { id: recipient.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });

  // ... then the sender renewed it (what resend and handover write) before the job ran.
  await prisma.recipient.update({
    where: { id: recipient.id },
    data: { expiresAt: new Date(Date.now() + 7 * 24 * 3600_000), expirationNotifiedAt: null },
  });

  await runRecipientExpired({ payload: { recipientId: recipient.id }, io: fakeIo() });

  const after = await prisma.recipient.findUniqueOrThrow({ where: { id: recipient.id } });

  expect(after.expirationNotifiedAt).toBeNull();
  expect(await expiredEntries(document.id, recipient.id)).toHaveLength(0);
  expect(await expiryMails(recipient.id)).toBe(0);
});

test('[A2-31]: an expiry job does nothing on a document that is no longer pending', async () => {
  const { document, recipient } = await seedSigner();

  await prisma.recipient.update({ where: { id: recipient.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
  await prisma.envelope.update({ where: { id: document.id }, data: { status: 'REJECTED' } });

  await runRecipientExpired({ payload: { recipientId: recipient.id }, io: fakeIo() });

  expect(await expiredEntries(document.id, recipient.id)).toHaveLength(0);
  expect(await expiryMails(recipient.id)).toBe(0);
});

test('[A2-31]: a deadline that passed still expires the recipient once', async () => {
  const { document, recipient } = await seedSigner();

  await prisma.recipient.update({ where: { id: recipient.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });

  await runRecipientExpired({ payload: { recipientId: recipient.id }, io: fakeIo() });
  await runRecipientExpired({ payload: { recipientId: recipient.id }, io: fakeIo() });

  expect(await expiredEntries(document.id, recipient.id)).toHaveLength(1);
  expect(await expiryMails(recipient.id)).toBe(2);
});

test('[A2-32]: a second expiry after a renewed deadline is logged and mailed again, a re-run is not', async () => {
  const { document, recipient } = await seedSigner();

  // First expiry.
  await prisma.recipient.update({ where: { id: recipient.id }, data: { expiresAt: new Date(Date.now() - 3_600_000) } });
  await runRecipientExpired({ payload: { recipientId: recipient.id }, io: fakeIo() });

  expect(await expiredEntries(document.id, recipient.id)).toHaveLength(1);
  expect(await expiryMails(recipient.id)).toBe(2);

  // The sender renewed the deadline (resend), and the new one passed too.
  await prisma.recipient.update({
    where: { id: recipient.id },
    data: { expiresAt: new Date(Date.now() - 60_000), expirationNotifiedAt: null },
  });
  await runRecipientExpired({ payload: { recipientId: recipient.id }, io: fakeIo() });

  expect(await expiredEntries(document.id, recipient.id)).toHaveLength(2);
  expect(await expiryMails(recipient.id)).toBe(4);

  // A re-run of the same (second) expiry after a lost claim writes and sends nothing more.
  await prisma.recipient.update({
    where: { id: recipient.id },
    data: { expirationNotifiedAt: new Date(Date.now() - 120_000) },
  });
  await runRecipientExpired({ payload: { recipientId: recipient.id }, io: fakeIo() });

  expect(await expiredEntries(document.id, recipient.id)).toHaveLength(2);
  expect(await expiryMails(recipient.id)).toBe(4);
});

const appRequestMetadata: ApiRequestMetadata = { requestMetadata: {}, source: 'app', auth: null };

test('[A2-36]: many parallel "Resend signed copy" calls answer at once: one queues, the rest are refused', async () => {
  const { user, team } = await seedUser();
  const document = await seedCompletedDocument(user, team.id, [`a2-36-${Date.now()}@test.documenso.com`], {
    internalVersion: 2,
    createDocumentOptions: { completedAt: new Date(Date.now() - 3_600_000) },
  });
  const signer = await prisma.recipient.findFirstOrThrow({ where: { envelopeId: document.id } });
  await prisma.recipient.update({ where: { id: signer.id }, data: { deliveryFailedAt: new Date() } });

  // More calls than this process has pool connections.
  const started = Date.now();
  const results = await Promise.allSettled(
    Array.from({ length: 40 }, async () =>
      resendCompletedCopy({
        envelopeId: document.id,
        recipientId: signer.id,
        userId: user.id,
        teamId: team.id,
        requestMetadata: appRequestMetadata,
      }),
    ),
  );
  const elapsed = Date.now() - started;

  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  const refusals = results.flatMap((result) => (result.status === 'rejected' ? [String(result.reason?.message)] : []));

  expect(fulfilled).toHaveLength(1);
  expect(refusals.every((message) => message === RESEND_COMPLETED_COPY_IN_PROGRESS_MESSAGE)).toBe(true);
  expect(elapsed).toBeLessThan(8_000);

  expect(
    await prisma.backgroundJob.count({
      where: { jobId: 'send.document.completed.emails', payload: { path: ['envelopeId'], equals: document.id } },
    }),
  ).toBe(1);

  const quota = await prisma.rateLimit.findMany({
    where: { action: RESEND_COMPLETED_COPY_QUOTA_ACTION, key: `recipient:${signer.id}` },
  });
  expect(quota.reduce((sum, row) => sum + row.count, 0)).toBe(1);
});

test('[A2-37]: a resend that renews an expired deadline writes one renewal entry, also with no email', async ({
  page,
}) => {
  const { user, team, document, recipient } = await seedSigner();

  const oldDeadline = new Date(Date.now() - 3_600_000);
  await prisma.recipient.update({
    where: { id: recipient.id },
    data: { expiresAt: oldDeadline, expirationNotifiedAt: new Date(Date.now() - 1_800_000) },
  });

  // The signing request email is off for this document, so the resend sends nothing.
  await prisma.documentMeta.update({
    where: { id: document.documentMetaId },
    data: { emailSettings: { recipientSigningRequest: false } },
  });

  await apiSignin({ page, email: user.email });

  const response = await page.context().request.post(`${NEXT_PUBLIC_WEBAPP_URL()}/api/trpc/envelope.redistribute`, {
    headers: { ...WEBAPP_ORIGIN_HEADERS, 'content-type': 'application/json', 'x-team-id': String(team.id) },
    data: JSON.stringify({ json: { envelopeId: document.id, recipients: [recipient.id] } }),
  });
  expect(response.status()).toBe(200);

  const after = await prisma.recipient.findUniqueOrThrow({ where: { id: recipient.id } });
  expect(after.expiresAt?.getTime()).toBeGreaterThan(Date.now());

  const entries = await prisma.documentAuditLog.findMany({
    where: { envelopeId: document.id, type: 'RECIPIENT_DEADLINE_RENEWED' },
  });

  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ userId: user.id });
  expect(entries[0].ipAddress).not.toBeNull();
  expect(entries[0].data).toMatchObject({
    recipientId: recipient.id,
    previousExpiresAt: oldDeadline.toISOString(),
    expiresAt: after.expiresAt?.toISOString(),
    wasExpired: true,
  });
});
