import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { HARD_DELETE_ENVELOPE_NOT_REMOVED, hardDeleteEnvelopeWithStoredRows } from './st-hard-delete-envelope';

/** A fake transaction client. `envelopeLeft` is the envelope count after the delete ran. */
const makeTx = (envelopeLeft: number) => {
  const tx = {
    envelope: {
      findUnique: vi.fn().mockResolvedValue({
        documentMetaId: 'meta_1',
        envelopeItems: [{ documentDataId: 'data_1' }],
      }),
      count: vi.fn().mockResolvedValue(envelopeLeft),
    },
    detachedDocumentData: {
      findMany: vi.fn().mockResolvedValue([{ documentDataId: 'data_0' }]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    envelopeItem: { findMany: vi.fn().mockResolvedValue([]) },
    documentAuditLog: {
      deleteMany: vi.fn().mockResolvedValue({ count: 3 }),
      create: vi.fn().mockResolvedValue({}),
    },
    documentMeta: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
    documentData: { deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
  };

  return tx;
};

describe('A2-25 review: a hard delete erases stored rows only when the envelope is gone', () => {
  it('erases the stored PDF and meta rows after a delete that removed the envelope', async () => {
    const tx = makeTx(0);

    await hardDeleteEnvelopeWithStoredRows(
      tx as unknown as Prisma.TransactionClient,
      { envelopeId: 'env_1' },
      async () => await Promise.resolve({ count: 1 }),
    );

    expect(tx.documentData.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['data_1', 'data_0'] } },
    });
    expect(tx.documentMeta.deleteMany).toHaveBeenCalled();
  });

  it('throws, and erases no stored row, when the delete removed nothing (envelope moved team)', async () => {
    const tx = makeTx(1);

    await expect(
      hardDeleteEnvelopeWithStoredRows(
        tx as unknown as Prisma.TransactionClient,
        { envelopeId: 'env_1' },
        async () => await Promise.resolve({ count: 0 }),
      ),
    ).rejects.toThrow(HARD_DELETE_ENVELOPE_NOT_REMOVED);

    expect(tx.documentData.deleteMany).not.toHaveBeenCalled();
    expect(tx.documentMeta.deleteMany).not.toHaveBeenCalled();
    expect(tx.detachedDocumentData.deleteMany).not.toHaveBeenCalled();
  });
});
