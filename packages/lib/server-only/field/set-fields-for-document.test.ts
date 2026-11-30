import { DocumentStatus, FieldType, Prisma, RecipientRole, SigningStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Solid Ten Sign (audit 2, A2-12): the bulk field save must not delete or move the field of a
// signer who already signed. The database is faked; the test watches the writes.

const state = vi.hoisted(() => ({
  writes: [] as string[],
  envelope: null as unknown,
  // The recipients as the save re-reads them under the lock (null: same as the first read).
  lockedRecipients: null as unknown[] | null,
}));

vi.mock('@documenso/prisma', () => {
  const tx = {
    $queryRaw: async () => [{ status: 'PENDING' }],
    field: {
      findMany: async () => (state.envelope as { fields: unknown[] }).fields,
      upsert: async ({ where }: { where: { id: number } }) => {
        state.writes.push(`upsert:${where.id}`);
        const env = state.envelope as { fields: Array<{ id: number }> };
        return { ...env.fields.find((f) => f.id === where.id), secondaryId: 'f' };
      },
      deleteMany: async ({ where }: { where: { id: { in: number[] } } }) => {
        state.writes.push(`delete:${where.id.in.join(',')}`);
        return { count: where.id.in.length };
      },
    },
    recipient: {
      findMany: async () => state.lockedRecipients ?? (state.envelope as { recipients: unknown[] }).recipients,
      findFirst: async () => null,
    },
    documentAuditLog: { create: async () => ({}), createMany: async () => ({}) },
  };

  return {
    prisma: {
      envelope: { findFirst: async () => state.envelope },
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => await fn(tx),
    },
  };
});

vi.mock('../envelope/get-envelope-by-id', () => ({
  getEnvelopeWhereInput: async () => ({ envelopeWhereInput: {} }),
}));

vi.mock('../field-logic/assert-field-logic', () => ({
  assertFieldLogicAllowed: async () => undefined,
  toFieldLogicDefinitions: () => [],
}));

const { setFieldsForDocument } = await import('./set-fields-for-document');

const decimal = (n: number) => new Prisma.Decimal(n);

const signer = { id: 1, email: 'a@x.io', role: RecipientRole.SIGNER, signingStatus: SigningStatus.SIGNED };
const other = { id: 2, email: 'b@x.io', role: RecipientRole.SIGNER, signingStatus: SigningStatus.NOT_SIGNED };

const storedField = (id: number, recipient: typeof signer, inserted: boolean) => ({
  id,
  secondaryId: `f_${id}`,
  envelopeId: 'env_1',
  envelopeItemId: 'item_1',
  type: FieldType.SIGNATURE,
  page: 1,
  positionX: decimal(10),
  positionY: decimal(10),
  width: decimal(10),
  height: decimal(5),
  fieldMeta: null,
  inserted,
  customText: '',
  recipientId: recipient.id,
  recipient,
});

const requested = (id: number, recipientId: number, pageX = 10) => ({
  id,
  envelopeItemId: 'item_1',
  type: FieldType.SIGNATURE,
  recipientId,
  pageNumber: 1,
  pageX,
  pageY: 10,
  pageWidth: 10,
  pageHeight: 5,
  fieldMeta: undefined,
});

const save = async (fields: ReturnType<typeof requested>[]) =>
  await setFieldsForDocument({
    userId: 1,
    teamId: 1,
    id: { type: 'envelopeId', id: 'env_1' },
    fields,
    requestMetadata: { source: 'app', auth: 'session', requestMetadata: {} } as never,
  }).then(
    () => null,
    (err: unknown) => err,
  );

beforeEach(() => {
  state.writes = [];
  state.lockedRecipients = null;
  state.envelope = {
    id: 'env_1',
    status: DocumentStatus.PENDING,
    completedAt: null,
    recipients: [signer, other],
    envelopeItems: [{ id: 'item_1' }],
    fields: [storedField(100, signer, true), storedField(200, other, false)],
  };
});

describe('setFieldsForDocument (A2-12)', () => {
  it('refuses to delete the signed field of a signer who signed', async () => {
    const error = await save([requested(200, 2)]);

    expect(error).toBeTruthy();
    expect(state.writes.filter((w) => w.startsWith('delete'))).toEqual([]);
  });

  it('refuses to move the signed field when the request names another recipient', async () => {
    const error = await save([requested(100, 2, 99), requested(200, 2)]);

    expect(error).toBeTruthy();
    expect(state.writes).toEqual([]);
  });

  it('still removes a field of a recipient who has not acted', async () => {
    const error = await save([requested(100, 1)]);

    expect(error).toBeNull();
    expect(state.writes).toContain('delete:200');
  });

  it('refuses a new field for a recipient who signed after the editor read the document (A2-12 review)', async () => {
    // The first read sees `other` pending; under the lock `other` has signed (a third signer is
    // still pending, so the document is not waiting for its seal).
    const third = { ...other, id: 3, email: 'c@x.io' };
    state.envelope = { ...(state.envelope as object), recipients: [signer, other, third] };
    state.lockedRecipients = [signer, { ...other, signingStatus: SigningStatus.SIGNED }, third];

    const error = await save([requested(100, 1), requested(200, 2), requested(300, 2)]);

    expect(error).toBeTruthy();
    expect(state.writes).toEqual([]);
  });

  it('still adds a new field for a recipient who has not acted', async () => {
    const error = await save([requested(100, 1), requested(200, 2), requested(300, 2)]);

    expect(error).toBeNull();
    expect(state.writes.filter((w) => w.startsWith('upsert'))).toHaveLength(3);
  });
});
