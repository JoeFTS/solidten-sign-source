import type { Prisma } from '@prisma/client';
import { DocumentStatus, SigningStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { AppError } from '../../errors/app-error';
import { isFieldWriteStillHeld } from './field-write-holder';
import { lockEnvelopeForFieldWrite } from './lock-field-write';

type Row = { id: number; token: string; signingStatus: SigningStatus };

// The reads the lock makes: the envelope row, the recipients, and the field.
const fakeTx = (recipients: Row[], field: { recipientId: number } | null) =>
  ({
    $queryRaw: async () => [{ status: DocumentStatus.PENDING }],
    recipient: {
      findMany: async ({ where }: { where: { id?: { in: number[] } } }) =>
        where.id ? recipients.filter((r) => where.id?.in.includes(r.id)) : recipients,
      findFirst: async ({ where }: { where: { id: number } }) => recipients.find((r) => r.id === where.id) ?? null,
    },
    field: {
      findFirst: async () => field,
    },
  }) as unknown as Prisma.TransactionClient;

const attempt = async (tx: Prisma.TransactionClient, token: string) => {
  try {
    await lockEnvelopeForFieldWrite(tx, { envelopeId: 'envelope_1', recipientIds: [1, 1], token, fieldId: 10 });
  } catch (err) {
    return AppError.parseError(err);
  }

  return null;
};

describe('lockEnvelopeForFieldWrite (A2-10)', () => {
  it('lets the current link holder write their own field', async () => {
    const tx = fakeTx([{ id: 1, token: 'new-token', signingStatus: SigningStatus.NOT_SIGNED }], { recipientId: 1 });

    expect(await attempt(tx, 'new-token')).toBeNull();
  });

  it('refuses the old link after a handover rotated the token (row still NOT_SIGNED)', async () => {
    const tx = fakeTx([{ id: 1, token: 'new-token', signingStatus: SigningStatus.NOT_SIGNED }], { recipientId: 1 });

    const error = await attempt(tx, 'old-token');

    expect(error?.statusCode).toBe(400);
  });

  it('refuses when the field moved to another recipient after the unlocked read', async () => {
    const tx = fakeTx([{ id: 1, token: 'tok', signingStatus: SigningStatus.NOT_SIGNED }], { recipientId: 2 });

    expect((await attempt(tx, 'tok'))?.statusCode).toBe(400);
  });

  it('refuses when the field is gone', async () => {
    const tx = fakeTx([{ id: 1, token: 'tok', signingStatus: SigningStatus.NOT_SIGNED }], null);

    expect((await attempt(tx, 'tok'))?.statusCode).toBe(400);
  });
});

describe('isFieldWriteStillHeld', () => {
  it('needs a token match and an unchanged field owner', () => {
    const base = { actor: { token: 'a' }, presentedToken: 'a', field: { recipientId: 5 }, expectedFieldRecipientId: 5 };

    expect(isFieldWriteStillHeld(base)).toBe(true);
    expect(isFieldWriteStillHeld({ ...base, presentedToken: 'b' })).toBe(false);
    expect(isFieldWriteStillHeld({ ...base, presentedToken: '', actor: { token: '' } })).toBe(false);
    expect(isFieldWriteStillHeld({ ...base, actor: undefined })).toBe(false);
    expect(isFieldWriteStillHeld({ ...base, field: { recipientId: 6 } })).toBe(false);
    expect(isFieldWriteStillHeld({ ...base, field: { recipientId: null } })).toBe(false);
  });
});
