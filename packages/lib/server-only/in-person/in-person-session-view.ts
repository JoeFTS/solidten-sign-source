/**
 * Solid Ten Sign (A2-18): what a device locked to in-person signing may read
 * about its own sign-in.
 *
 * While in-person signing runs, the host's sign-in on the device is locked, so
 * a signer holding the device cannot reach the host's account. The session reads
 * (/api/auth/session, /api/auth/session-json) and the root loader data still
 * returned the host's full user record: email, roles, 2FA flag and the saved
 * signature. On a locked sign-in they now return a reduced user: the id and the
 * display name stay (the pages need a signed-in shape), everything else is
 * blank. The server-side checks keep using the real sign-in.
 */
import { getInPersonLockId } from './in-person-lock';

type LockableSession = { id: string; stInPersonSessionId?: string | null };

type ViewUser = {
  id: number;
  name: string | null;
  email: string;
  emailVerified: Date | null;
  avatarImageId: string | null;
  twoFactorEnabled: boolean;
  roles: unknown[];
  signature: string | null;
  disabled: boolean;
};

type SessionResult<S extends LockableSession, U extends ViewUser> =
  | { session: S; user: U; isAuthenticated: true }
  | { session: null; user: null; isAuthenticated: false };

/** The user record a locked device may see: id and display name only. */
export const reduceUserForInPersonLock = <U extends ViewUser>(user: U): U => ({
  ...user,
  email: '',
  emailVerified: null,
  avatarImageId: null,
  twoFactorEnabled: false,
  roles: [],
  signature: null,
});

/**
 * The session result as the browser may see it. Unchanged unless the sign-in is
 * locked to in-person signing.
 */
export const toBrowserSessionView = async <S extends LockableSession, U extends ViewUser>(
  result: SessionResult<S, U>,
  getLockId: (session: LockableSession) => Promise<string | null> = getInPersonLockId,
): Promise<SessionResult<S, U> & { isInPersonLocked: boolean }> => {
  if (!result.isAuthenticated) {
    return { ...result, isInPersonLocked: false };
  }

  const lockId = await getLockId(result.session);

  if (!lockId) {
    return { ...result, isInPersonLocked: false };
  }

  return { ...result, user: reduceUserForInPersonLock(result.user), isInPersonLocked: true };
};
