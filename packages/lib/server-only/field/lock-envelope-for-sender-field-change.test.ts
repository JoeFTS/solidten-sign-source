import type { Prisma } from '@prisma/client';
import { DocumentStatus, RecipientRole, SigningStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { AppError } from '../../errors/app-error';
import { lockEnvelopeForSenderFieldChange } from './lock-envelope-for-sender-field-change';

type Recipient = { id: number; role: RecipientRole; signingStatus: SigningStatus };

// What the database holds once the lock is taken (the signer's write may have committed).
const fakeTx = (recipients: Recipient[], fields: Array<{ recipientId: number; inserted: boolean }>) =>
  ({
    $queryRaw: async () => [{ status: DocumentStatus.PENDING }],
    recipient: {
      findMany: async ({ where }: { where: { id?: { in: number[] }; role?: unknown } }) =>
        where.id ? recipients.filter((r) => where.id?.in.includes(r.id)) : recipients,
      findFirst: async () => null,
    },
    field: { findMany: async () => fields },
  }) as unknown as Prisma.TransactionClient;

const attempt = async (tx: Prisma.TransactionClient, recipientIds: number[]) => {
  try {
    await lockEnvelopeForSenderFieldChange(tx, { envelopeId: 'env_1', recipientIds });
  } catch (err) {
    return AppError.parseError(err);
  }

  return null;
};

const signer = (signingStatus: SigningStatus) => ({ id: 1, role: RecipientRole.SIGNER, signingStatus });
const other = { id: 2, role: RecipientRole.SIGNER, signingStatus: SigningStatus.NOT_SIGNED };

describe('lockEnvelopeForSenderFieldChange (A2-23)', () => {
  it('lets the sender change a field of a recipient who has not acted', async () => {
    const tx = fakeTx([signer(SigningStatus.NOT_SIGNED), other], [{ recipientId: 1, inserted: false }]);

    expect(await attempt(tx, [1])).toBeNull();
  });

  it('refuses when the signer filled in a field after the sender read the document', async () => {
    const tx = fakeTx([signer(SigningStatus.NOT_SIGNED), other], [{ recipientId: 1, inserted: true }]);

    expect((await attempt(tx, [1]))?.statusCode).toBe(400);
  });

  it('refuses when the recipient finished signing after the read', async () => {
    const tx = fakeTx([signer(SigningStatus.SIGNED), other], [{ recipientId: 1, inserted: false }]);

    expect((await attempt(tx, [1]))?.statusCode).toBe(400);
  });

  it('refuses when the recipient is gone', async () => {
    const tx = fakeTx([other], []);

    expect((await attempt(tx, [1]))?.statusCode).toBe(400);
  });
});
