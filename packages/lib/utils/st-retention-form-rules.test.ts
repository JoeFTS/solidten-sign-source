import { describe, expect, it } from 'vitest';

import {
  canSetDeletingRetentionRule,
  getRetentionDaysInputMin,
  getRetentionRefusalMessage,
} from './st-retention-form-rules';

describe('A2-38 review: who sees the full retention form', () => {
  it('a team manager or member may not set a deleting rule', () => {
    expect(canSetDeletingRetentionRule({ scopeType: 'team', teamRole: 'MANAGER', organisationRole: 'MEMBER' })).toBe(
      false,
    );
    expect(canSetDeletingRetentionRule({ scopeType: 'team', teamRole: 'MEMBER', organisationRole: 'MEMBER' })).toBe(
      false,
    );
  });

  it('a team admin or an organisation admin may', () => {
    expect(canSetDeletingRetentionRule({ scopeType: 'team', teamRole: 'ADMIN', organisationRole: 'MEMBER' })).toBe(
      true,
    );
    expect(canSetDeletingRetentionRule({ scopeType: 'team', teamRole: 'MANAGER', organisationRole: 'ADMIN' })).toBe(
      true,
    );
    expect(canSetDeletingRetentionRule({ scopeType: 'organisation', organisationRole: 'ADMIN' })).toBe(true);
  });

  it('at organisation level only an organisation admin may (a team role does not count)', () => {
    expect(
      canSetDeletingRetentionRule({ scopeType: 'organisation', teamRole: 'ADMIN', organisationRole: 'MANAGER' }),
    ).toBe(false);
  });

  it('the days input starts at the 30-day minimum for both actions', () => {
    expect(getRetentionDaysInputMin('SOFT_DELETE')).toBe(30);
    expect(getRetentionDaysInputMin('PURGE')).toBe(30);
  });
});

describe('A2-38 review: a refused save gives the plain reason', () => {
  it('shows the server reason for FORBIDDEN and INVALID_BODY', () => {
    expect(
      getRetentionRefusalMessage({
        code: 'FORBIDDEN',
        message: 'Only a team or organization admin can set a rule that deletes documents.',
      }),
    ).toBe('Only a team or organization admin can set a rule that deletes documents.');
    expect(
      getRetentionRefusalMessage({
        code: 'INVALID_BODY',
        message: 'A rule that deletes documents must keep them at least 30 days.',
      }),
    ).toBe('A rule that deletes documents must keep them at least 30 days.');
  });

  it('falls back (null) for any other error', () => {
    expect(getRetentionRefusalMessage({ code: 'UNKNOWN_ERROR', message: 'stack trace' })).toBeNull();
    expect(getRetentionRefusalMessage({ code: 'FORBIDDEN' })).toBeNull();
  });
});
