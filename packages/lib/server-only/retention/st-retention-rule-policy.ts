// Solid Ten Sign (A2-38): every rule that deletes documents has the same governance.
// Pure on purpose: no database import, so the rule has a unit test.
//
// Before, only a PURGE rule needed an admin, a 30-day minimum and a 7-day wait.
// A team MANAGER could save a 1-day SOFT_DELETE rule, and the next sweep hid every
// finished team document, ADMIN-visibility documents the manager cannot open included.
// Now SOFT_DELETE is held to the same rules. Turning a rule off stays with managers.

import type { TRetentionSettings } from '../../utils/retention';

/** Fewest days a PURGE rule keeps a finished document. */
export const RETENTION_PURGE_MIN_DAYS = 30;

/** Fewest days a SOFT_DELETE rule keeps a finished document. */
export const RETENTION_SOFT_DELETE_MIN_DAYS = 30;

/** Days after the last recorded rule change before any deleting rule acts. */
export const RETENTION_RULE_GRACE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Every enabled rule deletes documents (hides them or removes them). */
export const isDeletingRetentionRule = (rule: TRetentionSettings | null): rule is TRetentionSettings =>
  Boolean(rule?.enabled);

export const getRetentionMinimumDays = (action: TRetentionSettings['action']) =>
  action === 'PURGE' ? RETENTION_PURGE_MIN_DAYS : RETENTION_SOFT_DELETE_MIN_DAYS;

export const getRetentionMinimumMessage = (action: TRetentionSettings['action']) =>
  action === 'PURGE'
    ? `A rule that deletes documents permanently must keep them at least ${RETENTION_PURGE_MIN_DAYS} days.`
    : `A rule that deletes documents must keep them at least ${RETENTION_SOFT_DELETE_MIN_DAYS} days.`;

export const getRetentionAdminOnlyMessage = (action: TRetentionSettings['action']) =>
  action === 'PURGE'
    ? 'Only a team or organization admin can set a rule that deletes documents permanently.'
    : 'Only a team or organization admin can set a rule that deletes documents.';

export type RetentionHoldReason = 'BELOW_MINIMUM' | 'NO_RECORDED_CHANGE' | 'GRACE_PERIOD';

/**
 * Why the sweep must not act under this rule now, or null when it may.
 *
 * A rule with no recorded change (saved before changes were recorded) does not act
 * until it is saved again, so its grace period can start.
 */
export const getRetentionHoldReason = ({
  settings,
  lastChangeAt,
  now,
}: {
  settings: TRetentionSettings;
  lastChangeAt: Date | null;
  now: Date;
}): RetentionHoldReason | null => {
  if (settings.days < getRetentionMinimumDays(settings.action)) {
    return 'BELOW_MINIMUM';
  }

  if (!lastChangeAt) {
    return 'NO_RECORDED_CHANGE';
  }

  if (now.getTime() - lastChangeAt.getTime() < RETENTION_RULE_GRACE_DAYS * DAY_MS) {
    return 'GRACE_PERIOD';
  }

  return null;
};
