import { DocumentStatus, SigningStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { buildExpiryClaimWhere, expiryEventKey, hasAuditEntryForExpiry, isExpiryDue } from './recipient-expiry-event';

const now = new Date('2026-11-24T12:00:00.000Z');
const past = new Date('2026-11-24T11:00:00.000Z');
const future = new Date('2026-11-30T12:00:00.000Z');

const state = (overrides: Partial<Parameters<typeof isExpiryDue>[0]> = {}) => ({
  expiresAt: past,
  signingStatus: SigningStatus.NOT_SIGNED,
  envelopeStatus: DocumentStatus.PENDING,
  ...overrides,
});

describe('A2-31: an expiry job acts only on the current state', () => {
  it('a deadline that has passed on a pending envelope is due', () => {
    expect(isExpiryDue(state(), now)).toBe(true);
  });

  it('a renewed deadline (resend, handover) is not due', () => {
    expect(isExpiryDue(state({ expiresAt: future }), now)).toBe(false);
    expect(isExpiryDue(state({ expiresAt: null }), now)).toBe(false);
  });

  it('a finished, cancelled or signed request is not due', () => {
    expect(isExpiryDue(state({ envelopeStatus: DocumentStatus.COMPLETED }), now)).toBe(false);
    expect(isExpiryDue(state({ envelopeStatus: DocumentStatus.REJECTED }), now)).toBe(false);
    expect(isExpiryDue(state({ signingStatus: SigningStatus.SIGNED }), now)).toBe(false);
  });

  it('the claim update carries the same conditions as the sweep', () => {
    expect(buildExpiryClaimWhere(7, now)).toEqual({
      id: 7,
      expirationNotifiedAt: null,
      expiresAt: { not: null, lte: now },
      signingStatus: { notIn: [SigningStatus.SIGNED, SigningStatus.REJECTED] },
      envelope: { status: DocumentStatus.PENDING },
    });
  });
});

describe('A2-32: one expiry is the recipient plus the deadline that passed', () => {
  const first = new Date('2026-11-20T12:00:00.000Z');
  const second = new Date('2026-11-24T11:00:00.000Z');

  it('the key changes with the deadline', () => {
    expect(expiryEventKey(7, first)).not.toBe(expiryEventKey(7, second));
    expect(expiryEventKey(7, first)).toBe(expiryEventKey(7, new Date(first)));
  });

  it('an entry for the first deadline does not count for the second', () => {
    const entries = [
      { createdAt: new Date('2026-11-20T12:05:00.000Z'), data: { expiredDeadline: first.toISOString() } },
    ];

    expect(hasAuditEntryForExpiry(entries, first)).toBe(true);
    expect(hasAuditEntryForExpiry(entries, second)).toBe(false);
  });

  it('an older entry without the deadline counts only when written after this deadline passed', () => {
    const entries = [{ createdAt: new Date('2026-11-20T12:05:00.000Z'), data: { recipientId: 7 } }];

    expect(hasAuditEntryForExpiry(entries, first)).toBe(true);
    expect(hasAuditEntryForExpiry(entries, second)).toBe(false);
  });
});
