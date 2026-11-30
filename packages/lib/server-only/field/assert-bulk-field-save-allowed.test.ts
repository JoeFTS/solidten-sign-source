import type { Field, Recipient } from '@prisma/client';
import { RecipientRole, SigningStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { findBulkFieldSaveViolation } from './assert-bulk-field-save-allowed';

type Requested = { id?: number | null; recipientId: number; pageX: number };

const field = (id: number, recipientId: number, inserted: boolean, x = 10) =>
  ({ id, recipientId, inserted, positionX: { toNumber: () => x } }) as unknown as Field;

const signed = { id: 1, role: RecipientRole.SIGNER, signingStatus: SigningStatus.SIGNED } as Recipient;
const pending = { id: 2, role: RecipientRole.SIGNER, signingStatus: SigningStatus.NOT_SIGNED } as Recipient;

const hasFieldBeenChanged = (existing: Field, requested: Requested) =>
  existing.positionX.toNumber() !== requested.pageX;

const check = (existingFields: Field[], requestedFields: Requested[]) =>
  findBulkFieldSaveViolation({ existingFields, recipients: [signed, pending], requestedFields, hasFieldBeenChanged });

describe('findBulkFieldSaveViolation (A2-12)', () => {
  const existing = [field(100, 1, true), field(200, 2, false)];

  it('allows a save that keeps the signed field unchanged and edits the pending one', () => {
    expect(
      check(existing, [
        { id: 100, recipientId: 1, pageX: 10 },
        { id: 200, recipientId: 2, pageX: 55 },
      ]),
    ).toBeNull();
  });

  it('allows removing a field of a recipient who has not acted', () => {
    expect(check(existing, [{ id: 100, recipientId: 1, pageX: 10 }])).toBeNull();
  });

  it('refuses leaving out the signed field (it would be deleted)', () => {
    expect(check(existing, [{ id: 200, recipientId: 2, pageX: 10 }])).toEqual({ fieldId: 100, reason: 'REMOVED' });
  });

  it('refuses moving the signed field even when the request names another recipient', () => {
    expect(
      check(existing, [
        { id: 100, recipientId: 2, pageX: 99 },
        { id: 200, recipientId: 2, pageX: 10 },
      ]),
    ).toEqual({ fieldId: 100, reason: 'RECIPIENT_CHANGED' });

    expect(
      check(existing, [
        { id: 100, recipientId: 1, pageX: 99 },
        { id: 200, recipientId: 2, pageX: 10 },
      ]),
    ).toEqual({ fieldId: 100, reason: 'CHANGED' });
  });

  it('treats a recipient with a filled-in field as locked even before they finish', () => {
    const filled = [field(300, 2, true), field(301, 2, false)];

    expect(check(filled, [{ id: 300, recipientId: 2, pageX: 10 }])).toEqual({ fieldId: 301, reason: 'REMOVED' });
  });
});
