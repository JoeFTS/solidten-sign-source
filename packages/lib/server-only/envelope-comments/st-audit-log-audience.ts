// Solid Ten Sign: who reads an audit-log document decides which comment rows it holds (A2-9).
// Pure on purpose: no database import, so the rule has a unit test.

/**
 * - `team`: the team-only audit-log download (team members and server admins).
 *   It shows every thread with the comment text.
 * - `all-recipients`: every copy that leaves the team: the audit-log pages sealed
 *   into the signed PDF, which every recipient, CC and share-link holder can
 *   download and which the completion email attaches.
 */
export type TAuditLogAudience = 'team' | 'all-recipients';

type AuditLogLike = { type: string; data: unknown };

const getData = (log: AuditLogLike): Record<string, unknown> | null =>
  typeof log.data === 'object' && log.data !== null ? (log.data as Record<string, unknown>) : null;

/**
 * A comment row belongs to the shared thread only when the row says so.
 * Anything else (a private thread, or a row with missing data) counts as private.
 */
const isSharedThreadCommentRow = (log: AuditLogLike) => getData(log)?.isSharedThread === true;

/** A resolve/reopen row of the shared thread has no thread recipient. */
const isSharedThreadResolvedRow = (log: AuditLogLike) => {
  const data = getData(log);

  return data !== null && 'threadRecipientId' in data && data.threadRecipientId === null;
};

/**
 * Whether the text of this COMMENT_CREATED row may be shown to the audience.
 */
export const mayShowCommentBody = (log: AuditLogLike, audience: TAuditLogAudience) =>
  audience === 'team' || isSharedThreadCommentRow(log);

/**
 * The audit rows that the audience may read.
 *
 * For `all-recipients`:
 * - COMMENT_SETTINGS_UPDATED rows stay (they name no thread).
 * - COMMENT_CREATED rows of the shared thread stay with their text.
 * - COMMENT_CREATED rows of a private thread stay only as a line that a comment
 *   was written: any `body` is removed.
 * - COMMENT_THREAD_RESOLVED rows of a private thread are left out.
 * - Every other row is unchanged.
 */
export const filterAuditLogsForAudience = <T extends AuditLogLike>(
  auditLogs: T[],
  audience: TAuditLogAudience,
): T[] => {
  if (audience === 'team') {
    return auditLogs;
  }

  return auditLogs.flatMap((log): T[] => {
    if (log.type === 'COMMENT_THREAD_RESOLVED') {
      return isSharedThreadResolvedRow(log) ? [log] : [];
    }

    if (log.type === 'COMMENT_CREATED' && !isSharedThreadCommentRow(log)) {
      const data = getData(log);

      if (data === null || !('body' in data)) {
        return [log];
      }

      const { body: _body, ...rest } = data;

      return [{ ...log, data: rest }];
    }

    return [log];
  });
};
