import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TRetentionSettings } from '../../utils/retention';

// Solid Ten Sign (A2-38): a SOFT_DELETE rule has the same governance as a PURGE rule.
// The database is replaced; the governance and sweep code under test are real.

const DAY = 24 * 60 * 60 * 1000;

const state = vi.hoisted(() => ({
  teamRole: 'MANAGER' as 'ADMIN' | 'MANAGER' | 'MEMBER',
  isOrganisationAdmin: false,
  teamRule: null as unknown,
  lastChangeAt: null as Date | null,
  writes: [] as string[],
}));

vi.mock('@documenso/prisma', () => ({
  prisma: {
    team: {
      findUniqueOrThrow: vi.fn(async () => ({
        organisationId: 'org-1',
        organisation: { organisationGlobalSettings: { retentionSettings: null } },
      })),
      findUnique: vi.fn(async () => ({ organisationId: 'org-1' })),
    },
    teamGroup: { findMany: vi.fn(async () => [{ teamRole: state.teamRole }]) },
    organisationMember: { findFirst: vi.fn(async () => (state.isOrganisationAdmin ? { id: 1 } : null)) },
    stSettingsAuditLog: {
      findFirst: vi.fn(async () => (state.lastChangeAt ? { createdAt: state.lastChangeAt } : null)),
    },
    envelope: {
      // A completed team document with ADMIN visibility, finished 400 days ago.
      findUnique: vi.fn(async () => ({
        id: 'env-admin-only',
        teamId: 3,
        type: 'DOCUMENT',
        status: 'COMPLETED',
        completedAt: new Date(Date.now() - 400 * DAY),
        deletedAt: null,
      })),
    },
    $transaction: vi.fn(() => {
      state.writes.push('$transaction');
      return Promise.resolve({ result: 'SOFT_DELETED' });
    }),
  },
}));

vi.mock('./retention-rules', () => ({
  getTeamRetentionSettings: vi.fn(async () => state.teamRule),
  isRetentionDryRun: () => false,
}));

const { assertRetentionRuleChangeAllowed } = await import('./retention-governance');
const { applyRetentionToEnvelope } = await import('./apply-retention');
const { getRetentionHoldReason, RETENTION_SOFT_DELETE_MIN_DAYS } = await import('./st-retention-rule-policy');

const rule = (overrides: Partial<TRetentionSettings> = {}): TRetentionSettings => ({
  enabled: true,
  action: 'SOFT_DELETE',
  days: 30,
  includeRejected: false,
  includeCancelled: false,
  ...overrides,
});

const scope = { type: 'team' as const, teamId: 3 };

beforeEach(() => {
  state.teamRole = 'MANAGER';
  state.isOrganisationAdmin = false;
  state.teamRule = null;
  state.lastChangeAt = null;
  state.writes = [];
});

describe('who may set a SOFT_DELETE rule (A2-38)', () => {
  it('a team manager cannot turn on a soft-delete rule', async () => {
    await expect(
      assertRetentionRuleChangeAllowed({ scope, userId: 9, previous: null, next: rule({ days: 400 }) }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a 1-day soft-delete rule is refused, even for an admin', async () => {
    state.teamRole = 'ADMIN';

    await expect(
      assertRetentionRuleChangeAllowed({ scope, userId: 9, previous: null, next: rule({ days: 1 }) }),
    ).rejects.toMatchObject({ code: 'INVALID_BODY' });
  });

  it('a team admin or an organisation admin can set a 30-day soft-delete rule', async () => {
    state.teamRole = 'ADMIN';
    await expect(
      assertRetentionRuleChangeAllowed({ scope, userId: 9, previous: null, next: rule() }),
    ).resolves.toBeUndefined();

    state.teamRole = 'MEMBER';
    state.isOrganisationAdmin = true;
    await expect(
      assertRetentionRuleChangeAllowed({ scope, userId: 9, previous: null, next: rule() }),
    ).resolves.toBeUndefined();
  });

  it('a manager can still turn a rule off', async () => {
    await expect(
      assertRetentionRuleChangeAllowed({ scope, userId: 9, previous: rule(), next: rule({ enabled: false }) }),
    ).resolves.toBeUndefined();
  });
});

describe('when a SOFT_DELETE rule acts (A2-38)', () => {
  it('a new soft-delete rule leaves an ADMIN-visibility document untouched in the first sweep', async () => {
    state.teamRule = rule();
    state.lastChangeAt = new Date(Date.now() - 60 * 1000);

    expect(await applyRetentionToEnvelope({ envelopeId: 'env-admin-only', dryRun: false })).toEqual({
      result: 'SKIPPED',
      reason: 'Soft delete held back: GRACE_PERIOD',
    });
    expect(state.writes).toEqual([]);
  });

  it('a stored soft-delete rule below 30 days, or with no recorded change, does not act', async () => {
    state.teamRule = rule({ days: 1 });
    state.lastChangeAt = new Date(Date.now() - 30 * DAY);
    expect((await applyRetentionToEnvelope({ envelopeId: 'env-admin-only', dryRun: false })).result).toBe('SKIPPED');

    state.teamRule = rule();
    state.lastChangeAt = null;
    expect(await applyRetentionToEnvelope({ envelopeId: 'env-admin-only', dryRun: false })).toEqual({
      result: 'SKIPPED',
      reason: 'Soft delete held back: NO_RECORDED_CHANGE',
    });
    expect(state.writes).toEqual([]);
  });

  it('acts once the 7-day wait is over', async () => {
    state.teamRule = rule();
    state.lastChangeAt = new Date(Date.now() - 8 * DAY);

    expect((await applyRetentionToEnvelope({ envelopeId: 'env-admin-only', dryRun: false })).result).toBe(
      'SOFT_DELETED',
    );
    expect(state.writes).toEqual(['$transaction']);
  });
});

describe('getRetentionHoldReason', () => {
  const now = new Date('2026-11-24T12:00:00Z');

  it('holds below the minimum, without a recorded change, and inside 7 days', () => {
    expect(
      getRetentionHoldReason({ settings: rule({ days: RETENTION_SOFT_DELETE_MIN_DAYS - 1 }), lastChangeAt: null, now }),
    ).toBe('BELOW_MINIMUM');
    expect(getRetentionHoldReason({ settings: rule(), lastChangeAt: null, now })).toBe('NO_RECORDED_CHANGE');
    expect(getRetentionHoldReason({ settings: rule(), lastChangeAt: new Date(now.getTime() - 7 * DAY + 1), now })).toBe(
      'GRACE_PERIOD',
    );
    expect(getRetentionHoldReason({ settings: rule(), lastChangeAt: new Date(now.getTime() - 7 * DAY), now })).toBe(
      null,
    );
  });

  it('applies the same hold to a purge rule', () => {
    expect(getRetentionHoldReason({ settings: rule({ action: 'PURGE', days: 29 }), lastChangeAt: null, now })).toBe(
      'BELOW_MINIMUM',
    );
  });
});
