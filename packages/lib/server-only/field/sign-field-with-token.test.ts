import { DocumentStatus, FieldType, RecipientRole, SigningStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { extractInitials } from '../../utils/recipient-formatter';

// Solid Ten Sign (audit 2, A2-27 and A2-43 review): the version-1 token route
// (field.signFieldWithToken; the V1 page, its embed and V1 in-person use it). The database is
// faked; the test watches what the route writes.

const state = vi.hoisted(() => ({
  field: null as unknown,
  recipient: null as unknown,
  written: [] as Array<{ customText?: string | null }>,
  signatures: [] as Array<{ typedSignature?: string; signatureImageAsBase64?: string }>,
}));

vi.mock('@documenso/prisma', () => {
  const tx = {
    field: {
      update: async ({ data }: { data: { customText?: string } }) => {
        state.written.push(data);
        return { ...(state.field as object), ...data, secondaryId: 'f_1' };
      },
    },
    signature: {
      upsert: async ({ create }: { create: { typedSignature?: string; signatureImageAsBase64?: string } }) => {
        state.signatures.push(create);
        return create;
      },
    },
    documentAuditLog: { create: async () => ({}) },
  };

  return {
    prisma: {
      recipient: { findFirst: async () => state.recipient },
      field: { findFirst: async () => state.field },
      documentMeta: { findFirst: async () => null },
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => await fn(tx),
    },
  };
});

vi.mock('../user/assert-user-not-disabled', () => ({ assertSenderNotDisabled: async () => undefined }));
vi.mock('../document/validate-field-auth', () => ({ validateFieldAuth: async () => undefined }));
vi.mock('./lock-field-write', () => ({ lockEnvelopeForFieldWrite: async () => undefined }));

const { signFieldWithToken } = await import('./sign-field-with-token');

// The sender typed "Bob Smith"; the signer's account name is "Robert Smith".
const recipient = {
  id: 1,
  token: 'tok_1',
  name: 'Bob Smith',
  email: 'bob@example.com',
  role: RecipientRole.SIGNER,
  signingStatus: SigningStatus.NOT_SIGNED,
  expiresAt: null,
  expired: null,
};

const makeField = (type: FieldType, fieldMeta: unknown) => ({
  id: 10,
  secondaryId: 'f_10',
  type,
  page: 1,
  fieldMeta,
  inserted: false,
  customText: '',
  recipientId: recipient.id,
  recipient,
  envelope: {
    id: 'env_1',
    userId: 1,
    status: DocumentStatus.PENDING,
    deletedAt: null,
    internalVersion: 1,
    authOptions: null,
    recipients: [recipient],
  },
});

const sign = async (value: string, isBase64?: boolean) =>
  await signFieldWithToken({ token: recipient.token, fieldId: 10, value, isBase64 });

beforeEach(() => {
  state.recipient = recipient;
  state.written = [];
  state.signatures = [];
});

describe('signFieldWithToken: read-only NAME, INITIALS and EMAIL (A2-27)', () => {
  // The values the V1 page really sends (document-signing-auto-sign.tsx): fullName is the
  // signed-in user's account name when the emails match, or the "Full Name" the signer edited.
  const pageValues = {
    accountName: 'Robert Smith',
    editedName: 'B. Smith',
  };

  it('stores the recipient name for a read-only NAME, whatever name the page sent', async () => {
    state.field = makeField(FieldType.NAME, { type: 'name', readOnly: true });

    for (const sent of [pageValues.accountName, pageValues.editedName, recipient.name]) {
      await sign(sent);
    }

    expect(state.written.map((write) => write.customText)).toEqual(['Bob Smith', 'Bob Smith', 'Bob Smith']);
  });

  it('stores the initials of the recipient name for a read-only INITIALS', async () => {
    state.field = makeField(FieldType.INITIALS, { type: 'initials', readOnly: true });

    await sign(extractInitials(pageValues.accountName));
    await sign(extractInitials(pageValues.editedName));

    expect(state.written.map((write) => write.customText)).toEqual(['BS', 'BS']);
  });

  it('stores the recipient email for a read-only EMAIL, even when another address is sent', async () => {
    state.field = makeField(FieldType.EMAIL, { type: 'email', readOnly: true });

    await sign('Bob@Example.com');
    await sign('attacker@evil.example');

    expect(state.written.map((write) => write.customText)).toEqual(['bob@example.com', 'bob@example.com']);
  });

  it('keeps the signer-typed name on a NAME field that is not read-only', async () => {
    state.field = makeField(FieldType.NAME, { type: 'name' });

    await sign(pageValues.accountName);

    expect(state.written.map((write) => write.customText)).toEqual(['Robert Smith']);
  });
});
