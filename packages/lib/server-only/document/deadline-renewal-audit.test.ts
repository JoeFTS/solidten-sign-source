import { describe, expect, it } from 'vitest';

import { buildDeadlineRenewalAuditData } from './deadline-renewal-audit';

const now = new Date('2026-11-24T12:00:00.000Z');
const renewed = new Date('2026-12-24T12:00:00.000Z');

describe('A2-37: a renewed deadline is recorded', () => {
  it('records the old and new deadline and that the old one had passed', () => {
    expect(
      buildDeadlineRenewalAuditData(
        { id: 3, name: 'Ana', email: 'ana@example.com', expiresAt: new Date('2026-11-20T00:00:00.000Z') },
        renewed,
        now,
      ),
    ).toEqual({
      recipientId: 3,
      recipientName: 'Ana',
      recipientEmail: 'ana@example.com',
      previousExpiresAt: '2026-11-20T00:00:00.000Z',
      expiresAt: '2026-12-24T12:00:00.000Z',
      wasExpired: true,
    });
  });

  it('a deadline still ahead, or none, is not marked expired', () => {
    const base = { id: 3, name: '', email: 'ana@example.com' };

    expect(buildDeadlineRenewalAuditData({ ...base, expiresAt: renewed }, renewed, now).wasExpired).toBe(false);
    expect(buildDeadlineRenewalAuditData({ ...base, expiresAt: null }, renewed, now)).toMatchObject({
      previousExpiresAt: null,
      wasExpired: false,
    });
  });
});
