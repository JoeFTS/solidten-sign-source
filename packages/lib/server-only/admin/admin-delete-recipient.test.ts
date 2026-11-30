import { DocumentStatus, EnvelopeType, RecipientRole, SendStatus, SigningStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError, AppErrorCode } from '../../errors/app-error';

// Solid Ten Sign (audit 2, A2-42 review): the admin recipient delete must delete under the
// envelope lock, after re-checking that the recipient has still not signed. The database is
// faked: the "signer completed in between" case makes the locked re-check refuse.

const state = vi.hoisted(() => ({
  writes: [] as string[],
  jobs: [] as string[],
  signedInBetween: false,
  allSignedAfterDelete: false,
}));

vi.mock('@documenso/prisma', () => {
  const tx = {
    documentAuditLog: {
      create: async () => {
        state.writes.push('audit');
        return {};
      },
    },
    recipient: {
      delete: async ({ where }: { where: { id: number } }) => {
        state.writes.push(`delete:${where.id}`);
        return { id: where.id };
      },
    },
  };

  return {
    prisma: {
      recipient: {
        findFirst: async () => ({
          id: 7,
          token: 'tok_7',
          email: 'r@x.io',
          name: 'R',
          role: RecipientRole.SIGNER,
          signingStatus: SigningStatus.NOT_SIGNED,
          sendStatus: SendStatus.SENT,
          envelope: {
            id: 'env_1',
            secondaryId: 'document_1',
            type: EnvelopeType.DOCUMENT,
            status: DocumentStatus.PENDING,
            signatureLevel: null,
            completedAt: null,
            userId: 1,
            documentMeta: { signingOrder: 'PARALLEL' },
          },
        }),
        findMany: async () => [],
        updateMany: async () => ({ count: 0 }),
      },
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => await fn(tx),
    },
  };
});

vi.mock('../envelope/assert-envelope-mutable', () => ({ assertEnvelopeMutable: async () => undefined }));
vi.mock('../recipient/assert-recipient-change-allowed', () => ({ assertRecipientChangeAllowed: () => undefined }));

vi.mock('../envelope/envelope-transition-lock', () => ({
  RECIPIENT_CHANGED_MESSAGE: 'changed',
  getAwaitingSealReason: async () => (state.allSignedAfterDelete ? 'ALL_SIGNED' : null),
  lockEnvelopeForRecipientChange: async (_tx: unknown, _id: string, expected: Array<{ id: number }>) => {
    state.writes.push(`lock:${expected.map((recipient) => recipient.id).join(',')}`);

    if (state.signedInBetween) {
      throw new AppError(AppErrorCode.INVALID_REQUEST, { message: 'changed', statusCode: 409 });
    }

    return DocumentStatus.PENDING;
  },
}));

vi.mock('../../jobs/client', () => ({
  jobs: {
    triggerJob: async ({ name }: { name: string }) => {
      state.jobs.push(name);
    },
  },
}));

const { adminDeleteRecipient } = await import('./admin-delete-recipient');

const remove = async () =>
  await adminDeleteRecipient({
    recipientId: 7,
    reason: 'test',
    requestMetadata: { source: 'app', auth: 'session', requestMetadata: {} } as never,
  }).then(
    () => null,
    (err: unknown) => err,
  );

beforeEach(() => {
  state.writes = [];
  state.jobs = [];
  state.signedInBetween = false;
  state.allSignedAfterDelete = false;
});

describe('adminDeleteRecipient (A2-42 review)', () => {
  it('takes the envelope lock for the recipient before it deletes', async () => {
    expect(await remove()).toBeNull();
    expect(state.writes).toEqual(['lock:7', 'audit', 'delete:7']);
  });

  it('does not delete a recipient who signed between the read and the lock', async () => {
    state.signedInBetween = true;

    expect(await remove()).toBeInstanceOf(AppError);
    expect(state.writes.filter((write) => write.startsWith('delete'))).toEqual([]);
    expect(state.jobs).toEqual([]);
  });

  it('queues the seal when the decision made under the lock says every signer has signed', async () => {
    state.allSignedAfterDelete = true;

    expect(await remove()).toBeNull();
    expect(state.jobs).toContain('internal.seal-document');
  });
});
