import { describe, expect, it, vi } from 'vitest';

/**
 * Solid Ten Sign (A2-17): a recipient whose own access rule needs the account
 * (ACCOUNT on the recipient, none on the document) opens the embed page only
 * when signed in as that account, never as another account or locked in person.
 */
const lock = vi.hoisted(() => ({ id: null as string | null }));

vi.mock('@documenso/prisma', () => ({
  prisma: {
    recipient: {
      findFirst: async () => ({
        email: 'signer@example.com',
        envelopeId: 'envelope_1',
        authOptions: { accessAuth: ['ACCOUNT'], actionAuth: [] },
        envelope: { authOptions: null },
      }),
    },
    user: {
      findFirst: async () => ({ id: 5, email: 'signer@example.com' }),
    },
  },
}));

vi.mock('../in-person/in-person-lock', () => ({
  getInPersonLockId: async () => lock.id,
}));

const { isEmbedRecipientAccessAllowed } = await import('./embed-recipient-access');

const session = { id: 'session_1', stInPersonSessionId: null };

describe('isEmbedRecipientAccessAllowed (A2-17)', () => {
  it('refuses a signed-out link holder', async () => {
    expect(await isEmbedRecipientAccessAllowed({ token: 't', session: null, user: null })).toBe(false);
  });

  it('refuses another account', async () => {
    expect(await isEmbedRecipientAccessAllowed({ token: 't', session, user: { id: 9 } })).toBe(false);
  });

  it('allows the recipient account', async () => {
    expect(await isEmbedRecipientAccessAllowed({ token: 't', session, user: { id: 5 } })).toBe(true);
  });

  it('refuses the recipient account on a device locked to in-person signing, or disabled', async () => {
    lock.id = 'ips_1';
    expect(await isEmbedRecipientAccessAllowed({ token: 't', session, user: { id: 5 } })).toBe(false);
    lock.id = null;
    expect(await isEmbedRecipientAccessAllowed({ token: 't', session, user: { id: 5, disabled: true } })).toBe(false);
  });
});
