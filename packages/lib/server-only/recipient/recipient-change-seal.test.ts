import type { Prisma } from '@prisma/client';
import { DocumentStatus, EnvelopeType, RecipientRole, SigningStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../errors/app-error';
import { assertRecipientAddAllowedForStatus, deleteRemovedRecipientsUnderLock } from './recipient-removal-under-lock';
import { isSealDueAfterRecipientChange, queueSealAfterRecipientChange } from './seal-after-recipient-change';

const triggered = vi.hoisted(() => [] as unknown[]);

vi.mock('../../jobs/client', () => ({
  jobs: { triggerJob: async (job: unknown) => triggered.push(job) },
}));

type Row = { id: number; role: RecipientRole; signingStatus: SigningStatus };

// A fake table: deleteMany honours the id list and the "not signed, or CC" guard.
const fakeTx = (rows: Row[]) =>
  ({
    recipient: {
      findMany: async () => rows.filter((row) => row.role !== RecipientRole.CC),
      deleteMany: async ({ where }: { where: { id: { in: number[] } } }) => ({
        count: rows.filter(
          (row) =>
            where.id.in.includes(row.id) &&
            (row.role === RecipientRole.CC || row.signingStatus !== SigningStatus.SIGNED),
        ).length,
      }),
    },
  }) as unknown as Prisma.TransactionClient;

const pendingDocument = { id: 'env_1', type: EnvelopeType.DOCUMENT, status: DocumentStatus.PENDING };

describe('deleteRemovedRecipientsUnderLock (A2-42)', () => {
  it('removes a pending signer and a CC', async () => {
    const tx = fakeTx([
      { id: 1, role: RecipientRole.SIGNER, signingStatus: SigningStatus.NOT_SIGNED },
      { id: 2, role: RecipientRole.CC, signingStatus: SigningStatus.SIGNED },
    ]);

    await expect(deleteRemovedRecipientsUnderLock(tx, { envelopeId: 'env_1', recipientIds: [1, 2] })).resolves.toBe(
      undefined,
    );
  });

  it('refuses (and rolls back) when a removed signer has signed', async () => {
    const tx = fakeTx([{ id: 1, role: RecipientRole.SIGNER, signingStatus: SigningStatus.SIGNED }]);

    const error = await deleteRemovedRecipientsUnderLock(tx, { envelopeId: 'env_1', recipientIds: [1] }).catch(
      (err: unknown) => AppError.parseError(err),
    );

    expect(error?.statusCode).toBe(409);
  });
});

describe('assertRecipientAddAllowedForStatus (A2-20, bulk save)', () => {
  it('refuses an add on a document the seal moved on, and allows edits without adds', () => {
    expect(() => assertRecipientAddAllowedForStatus({ status: DocumentStatus.COMPLETED, isAdding: true })).toThrow();
    expect(() => assertRecipientAddAllowedForStatus({ status: DocumentStatus.PENDING, isAdding: true })).not.toThrow();
    expect(() =>
      assertRecipientAddAllowedForStatus({ status: DocumentStatus.COMPLETED, isAdding: false }),
    ).not.toThrow();
  });
});

describe('isSealDueAfterRecipientChange (A2-34)', () => {
  it('is due when every remaining signer signed after the change', async () => {
    const tx = fakeTx([
      { id: 1, role: RecipientRole.SIGNER, signingStatus: SigningStatus.SIGNED },
      { id: 2, role: RecipientRole.CC, signingStatus: SigningStatus.SIGNED },
    ]);

    expect(await isSealDueAfterRecipientChange(tx, pendingDocument)).toBe(true);
  });

  it('is not due while a signer is pending, with no signers left, on a draft or a template', async () => {
    const pending = fakeTx([
      { id: 1, role: RecipientRole.SIGNER, signingStatus: SigningStatus.SIGNED },
      { id: 3, role: RecipientRole.SIGNER, signingStatus: SigningStatus.NOT_SIGNED },
    ]);
    const signed = fakeTx([{ id: 1, role: RecipientRole.SIGNER, signingStatus: SigningStatus.SIGNED }]);

    expect(await isSealDueAfterRecipientChange(pending, pendingDocument)).toBe(false);
    expect(await isSealDueAfterRecipientChange(fakeTx([]), pendingDocument)).toBe(false);
    expect(await isSealDueAfterRecipientChange(signed, { ...pendingDocument, status: DocumentStatus.DRAFT })).toBe(
      false,
    );
    expect(await isSealDueAfterRecipientChange(signed, { ...pendingDocument, type: EnvelopeType.TEMPLATE })).toBe(
      false,
    );
  });

  it('queues the same seal job completion queues', async () => {
    await queueSealAfterRecipientChange({ envelope: { secondaryId: 'document_42' } });

    expect(triggered).toEqual([
      { name: 'internal.seal-document', payload: { documentId: 42, requestMetadata: undefined } },
    ]);
  });
});
