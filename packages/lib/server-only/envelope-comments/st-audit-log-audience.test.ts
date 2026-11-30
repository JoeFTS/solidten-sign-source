import { describe, expect, it, vi } from 'vitest';

vi.mock('@documenso/prisma', () => ({
  prisma: {
    envelopeComment: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        [
          { id: 'c-shared', body: 'SHARED TEXT' },
          { id: 'c-private-b', body: 'PRIVATE TEXT OF B' },
          { id: 'c-team-reply-b', body: 'TEAM REPLY TO B' },
        ].filter((comment) => where.id.in.includes(comment.id)),
      ),
    },
  },
}));

const { attachCommentBodiesToAuditLogs } = await import('./comment-records');
const { filterAuditLogsForAudience, mayShowCommentBody } = await import('./st-audit-log-audience');

const created = (commentId: string, isSharedThread: boolean, threadRecipientId: number | null) => ({
  type: 'COMMENT_CREATED',
  data: {
    commentId,
    threadId: `t-${commentId}`,
    isSharedThread,
    threadRecipientId,
    authorType: 'RECIPIENT',
    authorRecipientId: threadRecipientId,
    length: 10,
  },
});

const logs = [
  { type: 'COMMENT_SETTINGS_UPDATED', data: { enabled: true, sharedThread: false } },
  created('c-shared', true, null),
  created('c-private-b', false, 2),
  created('c-team-reply-b', false, 2),
  { type: 'COMMENT_THREAD_RESOLVED', data: { threadId: 't-shared', threadRecipientId: null, resolved: true } },
  { type: 'COMMENT_THREAD_RESOLVED', data: { threadId: 't-b', threadRecipientId: 2, resolved: true } },
  { type: 'DOCUMENT_RECIPIENT_COMPLETED', data: { recipientId: 2 } },
];

const allText = (value: unknown) => JSON.stringify(value);

describe('audit-log audience (A2-9)', () => {
  it('the copy for all recipients holds no private-thread text', async () => {
    const result = await attachCommentBodiesToAuditLogs(logs, 'all-recipients');

    expect(allText(result)).toContain('SHARED TEXT');
    expect(allText(result)).not.toContain('PRIVATE TEXT OF B');
    expect(allText(result)).not.toContain('TEAM REPLY TO B');
  });

  it('the copy for all recipients keeps a private comment as a line without text, and drops its resolve row', async () => {
    const result = await attachCommentBodiesToAuditLogs(logs, 'all-recipients');

    expect(result.map((log) => log.type)).toEqual([
      'COMMENT_SETTINGS_UPDATED',
      'COMMENT_CREATED',
      'COMMENT_CREATED',
      'COMMENT_CREATED',
      'COMMENT_THREAD_RESOLVED',
      'DOCUMENT_RECIPIENT_COMPLETED',
    ]);

    const privateRows = result.filter(
      (log) => log.type === 'COMMENT_CREATED' && (log.data as { isSharedThread: boolean }).isSharedThread === false,
    );

    expect(privateRows).toHaveLength(2);
    expect(privateRows.every((log) => !('body' in (log.data as object)))).toBe(true);
  });

  it('the team copy keeps every thread with its text', async () => {
    const result = await attachCommentBodiesToAuditLogs(logs, 'team');

    expect(result).toHaveLength(logs.length);
    expect(allText(result)).toContain('PRIVATE TEXT OF B');
    expect(allText(result)).toContain('TEAM REPLY TO B');
    expect(allText(result)).toContain('SHARED TEXT');
  });

  it('removes a body that a private row already carries, and treats a row without isSharedThread as private', () => {
    const result = filterAuditLogsForAudience(
      [
        { type: 'COMMENT_CREATED', data: { commentId: 'x', isSharedThread: false, body: 'LEAK' } },
        { type: 'COMMENT_CREATED', data: { commentId: 'y', body: 'LEAK TOO' } },
      ],
      'all-recipients',
    );

    expect(allText(result)).not.toContain('LEAK');
    expect(mayShowCommentBody({ type: 'COMMENT_CREATED', data: {} }, 'all-recipients')).toBe(false);
    expect(mayShowCommentBody({ type: 'COMMENT_CREATED', data: {} }, 'team')).toBe(true);
  });

  it('drops a resolve row with missing thread data from the copy for all recipients', () => {
    expect(filterAuditLogsForAudience([{ type: 'COMMENT_THREAD_RESOLVED', data: null }], 'all-recipients')).toEqual([]);
  });
});
