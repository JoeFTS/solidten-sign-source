import { describe, expect, it } from 'vitest';

import { CONFIDENTIAL_LINK_DEFAULT_DAYS, getConfidentialLinkExpiry } from './confidential-access-rules';
import {
  generateApprovalToken,
  getConfidentialLinkRequestExpiry,
  hashApprovalToken,
  isApprovalTokenFormat,
  isConfidentialLinkRequestOpen,
  isConfidentialLinkRequestPending,
  pickConfidentialLinkApprovers,
} from './confidential-link-request-rules';

const DAY = 24 * 60 * 60 * 1000;

describe('confidential link lifetime', () => {
  it('is 60 days by default: open on day 59, closed on day 61', () => {
    const completedAt = new Date('2026-10-01T12:00:00Z');
    const expiresAt = getConfidentialLinkExpiry({
      completedAt,
      lastCompletedEmailAt: null,
      turnedOnAt: null,
      days: CONFIDENTIAL_LINK_DEFAULT_DAYS,
    });

    expect(expiresAt?.getTime()).toBe(completedAt.getTime() + 60 * DAY);
  });
});

describe('approval token', () => {
  it('is 32 random bytes in base64url, and differs each time', () => {
    const a = generateApprovalToken();
    const b = generateApprovalToken();

    expect(Buffer.from(a, 'base64url')).toHaveLength(32);
    expect(isApprovalTokenFormat(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('refuses anything that is not such a token before any lookup', () => {
    expect(isApprovalTokenFormat('')).toBe(false);
    expect(isApprovalTokenFormat(`${generateApprovalToken()}x`)).toBe(false);
    expect(isApprovalTokenFormat('a'.repeat(42))).toBe(false);
    expect(isApprovalTokenFormat(`${'a'.repeat(42)}/`)).toBe(false);
  });

  it('is stored as a hash that is stable and never the token itself', () => {
    const token = generateApprovalToken();

    expect(hashApprovalToken(token)).toBe(hashApprovalToken(token));
    expect(hashApprovalToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApprovalToken(token)).not.toContain(token);
    expect(hashApprovalToken(token)).not.toBe(hashApprovalToken(generateApprovalToken()));
  });
});

describe('request lifetime', () => {
  const createdAt = new Date('2026-12-01T00:00:00Z');
  const expiresAt = getConfidentialLinkRequestExpiry(createdAt);

  it('ends 7 days after it was made', () => {
    expect(expiresAt.getTime() - createdAt.getTime()).toBe(7 * DAY);
  });

  it('is open until approved or expired', () => {
    expect(isConfidentialLinkRequestOpen({ approvedAt: null, expiresAt }, new Date(createdAt.getTime() + DAY))).toBe(
      true,
    );
    expect(isConfidentialLinkRequestOpen({ approvedAt: null, expiresAt }, expiresAt)).toBe(false);
    expect(isConfidentialLinkRequestOpen({ approvedAt: createdAt, expiresAt }, createdAt)).toBe(false);
  });
});

describe('pending request (the recipient already asked)', () => {
  it('counts an approval of the last 10 minutes, not an older one or a closed request', () => {
    const now = new Date('2026-12-09T12:00:00Z');
    const expiresAt = new Date(now.getTime() + DAY);
    const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60 * 1000);

    expect(isConfidentialLinkRequestPending({ approvedAt: minutesAgo(9), expiresAt }, now)).toBe(true);
    expect(isConfidentialLinkRequestPending({ approvedAt: minutesAgo(11), expiresAt }, now)).toBe(false);
    expect(isConfidentialLinkRequestPending({ approvedAt: null, expiresAt: minutesAgo(1) }, now)).toBe(false);
    expect(isConfidentialLinkRequestPending({ approvedAt: null, expiresAt }, now)).toBe(true);
  });
});

describe('who approves', () => {
  const sender = { id: 1, email: 'sender@example.com', name: 'Sender' };
  const admins = [
    { id: 2, email: 'a@example.com', name: 'A' },
    { id: 3, email: 'b@example.com', name: 'B' },
    { id: 2, email: 'a@example.com', name: 'A' },
  ];

  it('is the sender while the sender can act, even with admins', () => {
    expect(pickConfidentialLinkApprovers({ sender, isSenderActive: true, teamAdmins: admins })).toEqual({
      notified: 'SENDER',
      approvers: [sender],
    });
  });

  it('is each team admin once when the sender cannot act', () => {
    const result = pickConfidentialLinkApprovers({ sender, isSenderActive: false, teamAdmins: admins });

    expect(result.notified).toBe('TEAM_ADMINS');
    expect(result.approvers.map(({ id }) => id)).toEqual([2, 3]);
  });

  it('falls back to the sender when there is no admin, so the page answers the same', () => {
    expect(pickConfidentialLinkApprovers({ sender, isSenderActive: false, teamAdmins: [] })).toEqual({
      notified: 'SENDER',
      approvers: [sender],
    });
  });
});
