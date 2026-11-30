import { describe, expect, it, vi } from 'vitest';

/**
 * Solid Ten Sign (A2-16): an API token is made only from a recent sign-in of the
 * user's own browser, with the 2FA code when 2FA is on.
 */
const user = vi.hoisted(() => ({ twoFactorEnabled: false }));

vi.mock('@documenso/prisma', () => ({
  prisma: {
    user: {
      findUniqueOrThrow: async () => ({
        id: 1,
        email: 'admin@example.com',
        twoFactorEnabled: user.twoFactorEnabled,
        twoFactorSecret: null,
        twoFactorBackupCodes: null,
      }),
    },
  },
}));

const { assertApiTokenCreateStepUp } = await import('./api-token-step-up');

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

const run = (session: Parameters<typeof assertApiTokenCreateStepUp>[0]['session'], twoFactorCode?: string) =>
  assertApiTokenCreateStepUp({ session, userId: 1, twoFactorCode });

describe('assertApiTokenCreateStepUp (A2-16)', () => {
  it('passes a sign-in from the last 10 minutes', async () => {
    user.twoFactorEnabled = false;
    await expect(run({ createdAt: minutesAgo(1) })).resolves.toBeUndefined();
  });

  it('refuses a stale sign-in', async () => {
    await expect(run({ createdAt: minutesAgo(11) })).rejects.toMatchObject({
      code: 'SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN',
      // A2-16 review: the words name the API token, not "how you sign in".
      message: expect.stringContaining('sign in again to create an API token'),
    });
  });

  it('refuses an API token, an embed and an in-person device', async () => {
    await expect(run(null)).rejects.toMatchObject({ code: 'SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN' });
    await expect(run({ createdAt: minutesAgo(1), isEmbed: true })).rejects.toMatchObject({
      code: 'SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN',
    });
    await expect(run({ createdAt: minutesAgo(1), stInPersonSessionId: 'ips_1' })).rejects.toMatchObject({
      code: 'SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN',
    });
  });

  it('needs the 2FA code when 2FA is on', async () => {
    user.twoFactorEnabled = true;
    await expect(run({ createdAt: minutesAgo(1) })).rejects.toMatchObject({
      code: 'TWO_FACTOR_CODE_REQUIRED_TO_CHANGE_SIGN_IN',
      message: expect.stringContaining('backup codes, to create an API token'),
    });
    user.twoFactorEnabled = false;
  });
});
