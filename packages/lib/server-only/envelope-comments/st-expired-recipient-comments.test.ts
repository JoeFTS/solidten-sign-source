import { beforeEach, describe, expect, it, vi } from 'vitest';

// Solid Ten Sign (A2-22): an expired signing link posts no comment and reads no thread.
// The database, jobs and team settings are replaced; the comment code under test is real.

const state = vi.hoisted(() => ({
  expiresAt: null as Date | null,
  signingStatus: 'NOT_SIGNED' as 'NOT_SIGNED' | 'SIGNED',
  writes: [] as string[],
  jobs: [] as unknown[],
}));

vi.mock('@documenso/prisma', () => {
  const write = (name: string) =>
    vi.fn(() => {
      state.writes.push(name);
      return Promise.reject(new Error(`unexpected write: ${name}`));
    });

  return {
    prisma: {
      recipient: {
        findFirst: vi.fn(async () => ({
          id: 1,
          email: 'signer@example.com',
          name: 'Signer',
          role: 'SIGNER',
          signingStatus: state.signingStatus,
          token: 'token-1',
          expiresAt: state.expiresAt,
          envelope: {
            id: 'env-1',
            teamId: 7,
            type: 'DOCUMENT',
            status: 'PENDING',
            deletedAt: null,
            internalVersion: 2,
            authOptions: null,
          },
        })),
      },
      envelopeCommentSettings: {
        findUnique: vi.fn(async () => ({ enabled: true, sharedThread: false })),
      },
      envelopeCommentThread: {
        findMany: vi.fn(async () => [
          {
            id: 'thread-1',
            key: 'recipient:1:signer@example.com',
            comments: [
              {
                id: 'c-1',
                authorType: 'TEAM',
                authorName: 'Team',
                authorEmail: 'team@example.com',
                authorRecipientId: null,
                body: 'TEAM REPLY',
                createdAt: new Date('2026-11-01T00:00:00Z'),
              },
            ],
          },
        ]),
        upsert: write('envelopeCommentThread.upsert'),
      },
      envelopeComment: { create: write('envelopeComment.create') },
      documentAuditLog: { create: write('documentAuditLog.create') },
      $transaction: write('$transaction'),
    },
  };
});

vi.mock('../../jobs/client', () => ({
  jobs: {
    triggerJob: vi.fn((job: unknown) => {
      state.jobs.push(job);
      return Promise.resolve();
    }),
  },
}));

vi.mock('../team/get-team-settings', () => ({
  getTeamSettings: vi.fn(async () => ({ commentsEnabled: true, commentsSharedThread: false })),
}));

vi.mock('../document/is-recipient-authorized', () => ({
  isRecipientAuthorized: vi.fn(async () => true),
}));

vi.mock('../webhooks/trigger/trigger-webhook', () => ({
  triggerWebhook: vi.fn(async () => undefined),
}));

const { getCommentsForRecipient, postRecipientComment } = await import('./envelope-comments');
const { RECIPIENT_EXPIRED_COMMENTS_MESSAGE } = await import('../../utils/envelope-comments');

beforeEach(() => {
  state.writes = [];
  state.jobs = [];
  state.signingStatus = 'NOT_SIGNED';
});

describe('comments on an expired signing link (A2-22)', () => {
  it('posting is refused with RECIPIENT_EXPIRED and writes nothing', async () => {
    state.expiresAt = new Date(Date.now() - 60_000);

    await expect(postRecipientComment({ token: 'token-1', body: 'late question' })).rejects.toMatchObject({
      code: 'RECIPIENT_EXPIRED',
    });

    expect(state.writes).toEqual([]);
    expect(state.jobs).toEqual([]);
  });

  it('reading shows comments closed and returns no thread', async () => {
    state.expiresAt = new Date(Date.now() - 60_000);

    const result = await getCommentsForRecipient({ token: 'token-1' });

    expect(result).toMatchObject({
      enabled: true,
      isClosed: true,
      closedMessage: RECIPIENT_EXPIRED_COMMENTS_MESSAGE,
      comments: [],
    });
  });

  it('a link that has not expired still reads its thread', async () => {
    state.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const result = await getCommentsForRecipient({ token: 'token-1' });

    expect(result).toMatchObject({ enabled: true, isClosed: false });
    expect(JSON.stringify(result)).toContain('TEAM REPLY');
  });

  it('a signer who signed before the deadline still reads their thread after it (A2-22 review)', async () => {
    state.expiresAt = new Date(Date.now() - 60_000);
    state.signingStatus = 'SIGNED';

    const result = await getCommentsForRecipient({ token: 'token-1' });

    expect(result).toMatchObject({ enabled: true, isClosed: true });
    expect(result).not.toMatchObject({ closedMessage: RECIPIENT_EXPIRED_COMMENTS_MESSAGE });
    expect(JSON.stringify(result)).toContain('TEAM REPLY');
  });
});
