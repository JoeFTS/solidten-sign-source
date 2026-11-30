import { describe, expect, it, vi } from 'vitest';

vi.mock('./in-person-lock', () => ({ getInPersonLockId: async () => null }));

const { toBrowserSessionView } = await import('./in-person-session-view');

/** Solid Ten Sign (A2-18): a locked device never reads the host's user record. */
const host = {
  id: 3,
  name: 'Host Name',
  email: 'host@example.com',
  emailVerified: new Date('2026-01-01'),
  avatarImageId: 'avatar_1',
  twoFactorEnabled: true,
  roles: ['ADMIN'],
  signature: 'data:image/png;base64,HOSTSIG',
  disabled: false,
};

const signedIn = (stInPersonSessionId: string | null) => ({
  session: { id: 'session_1', stInPersonSessionId },
  user: host,
  isAuthenticated: true as const,
});

describe('toBrowserSessionView (A2-18)', () => {
  it('hides the host record from a device locked to in-person signing', async () => {
    const view = await toBrowserSessionView(signedIn('ips_1'), async () => 'ips_1');

    expect(view.isAuthenticated).toBe(true);
    expect(view.isInPersonLocked).toBe(true);
    expect(view.user).toMatchObject({ id: 3, name: 'Host Name', email: '', roles: [], twoFactorEnabled: false });
    expect(view.user?.signature).toBeNull();
    expect(JSON.stringify(view)).not.toContain('host@example.com');
    expect(JSON.stringify(view)).not.toContain('HOSTSIG');
  });

  it('leaves a normal sign-in and a signed-out result unchanged', async () => {
    const view = await toBrowserSessionView(signedIn(null), async () => null);
    expect(view.user).toEqual(host);
    expect(view.isInPersonLocked).toBe(false);

    const out = await toBrowserSessionView({ session: null, user: null, isAuthenticated: false });
    expect(out.user).toBeNull();
  });
});
