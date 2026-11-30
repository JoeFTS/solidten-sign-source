import type { Prisma } from '@prisma/client';
import { DocumentStatus, SigningStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { AppError } from '../../errors/app-error';
import { lockEnvelopeForRecipientAdd } from './lock-envelope-for-recipient-add';

const fakeTx = (status: DocumentStatus, signers: SigningStatus[]) =>
  ({
    $queryRaw: async () => [{ status }],
    recipient: { findMany: async () => signers.map((signingStatus) => ({ signingStatus })) },
  }) as unknown as Prisma.TransactionClient;

const attempt = async (status: DocumentStatus, signers: SigningStatus[]) => {
  try {
    await lockEnvelopeForRecipientAdd(fakeTx(status, signers), 'env_1');
  } catch (err) {
    return AppError.parseError(err);
  }

  return null;
};

describe('lockEnvelopeForRecipientAdd (A2-20)', () => {
  it('allows an add on a draft and on a pending document with a signer still to sign', async () => {
    expect(await attempt(DocumentStatus.DRAFT, [])).toBeNull();
    expect(await attempt(DocumentStatus.PENDING, [SigningStatus.SIGNED, SigningStatus.NOT_SIGNED])).toBeNull();
  });

  it('refuses while the document waits for its seal (every signer signed)', async () => {
    expect((await attempt(DocumentStatus.PENDING, [SigningStatus.SIGNED]))?.statusCode).toBe(400);
  });

  it('refuses when a decline sent the document to its seal', async () => {
    expect(
      (await attempt(DocumentStatus.PENDING, [SigningStatus.REJECTED, SigningStatus.NOT_SIGNED]))?.statusCode,
    ).toBe(400);
  });

  it('refuses once the seal committed COMPLETED after the unlocked read', async () => {
    expect(await attempt(DocumentStatus.COMPLETED, [SigningStatus.SIGNED])).not.toBeNull();
    expect(await attempt(DocumentStatus.REJECTED, [])).not.toBeNull();
  });
});
