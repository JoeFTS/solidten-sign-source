import type { Recipient } from '@prisma/client';
import { DocumentStatus, EnvelopeType, RecipientRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { isRecipientEmailHandover, shouldNotifyPreviousOfHandover } from './is-email-handover';
import { prepareRecipientEmailChanges } from './recipient-email-change';

vi.mock('@documenso/prisma', () => ({
  prisma: {
    envelope: {
      findUniqueOrThrow: async () => ({ documentMeta: { envelopeExpirationPeriod: null } }),
    },
  },
}));

const row = (role: RecipientRole) =>
  ({
    id: 7,
    email: 'old@example.com',
    name: 'Old',
    role,
    token: 'old-token',
    expiresAt: null,
  }) as unknown as Recipient;

const envelope = { id: 'envelope_1', type: EnvelopeType.DOCUMENT, status: DocumentStatus.PENDING, internalVersion: 2 };

describe('prepareRecipientEmailChanges (A2-11)', () => {
  it.each([
    RecipientRole.CC,
    RecipientRole.SIGNER,
    RecipientRole.APPROVER,
    RecipientRole.VIEWER,
  ])('gives a re-addressed %s row on a sent document a new link token', async (role) => {
    const changes = await prepareRecipientEmailChanges({
      envelope,
      changes: [{ previous: row(role), newEmail: 'new@example.com' }],
      resultingRecipients: [{ id: 7, email: 'new@example.com' }],
    });

    const data = changes.resetDataFor(7) as { token?: string };

    expect(data.token).toBeTruthy();
    expect(data.token).not.toBe('old-token');
  });

  it('keeps the token for a name-only change or a draft', async () => {
    const nameOnly = await prepareRecipientEmailChanges({
      envelope,
      changes: [{ previous: row(RecipientRole.CC), newEmail: 'OLD@example.com ' }],
      resultingRecipients: [{ id: 7, email: 'old@example.com' }],
    });

    expect(nameOnly.resetDataFor(7)).toEqual({});

    const draft = await prepareRecipientEmailChanges({
      envelope: { ...envelope, status: DocumentStatus.DRAFT },
      changes: [{ previous: row(RecipientRole.CC), newEmail: 'new@example.com' }],
      resultingRecipients: [{ id: 7, email: 'new@example.com' }],
    });

    expect(draft.resetDataFor(7)).toEqual({});
  });
});

describe('isRecipientEmailHandover', () => {
  it('is a handover only on a pending document with a different address', () => {
    expect(
      isRecipientEmailHandover({ status: DocumentStatus.PENDING, previousEmail: 'a@x.io', newEmail: 'b@x.io' }),
    ).toBe(true);
    expect(
      isRecipientEmailHandover({ status: DocumentStatus.PENDING, previousEmail: 'a@x.io', newEmail: 'A@x.io' }),
    ).toBe(false);
    expect(
      isRecipientEmailHandover({ status: DocumentStatus.PENDING, previousEmail: 'a@x.io', newEmail: undefined }),
    ).toBe(false);
    expect(
      isRecipientEmailHandover({ status: DocumentStatus.DRAFT, previousEmail: 'a@x.io', newEmail: 'b@x.io' }),
    ).toBe(false);
  });

  it('sends the old address no move notice when it was only a CC', () => {
    expect(shouldNotifyPreviousOfHandover(RecipientRole.CC)).toBe(false);
    expect(shouldNotifyPreviousOfHandover(RecipientRole.SIGNER)).toBe(true);
  });
});
