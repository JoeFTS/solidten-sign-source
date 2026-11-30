/**
 * Solid Ten Sign (A2-17): the embed signing page uses the same ACCESS rule as
 * /sign/<token> and every tRPC call with a link token (assertRecipientTokenAccess).
 *
 * The version-1 embed loader derived the rule from the document only, so a
 * recipient-level ACCOUNT requirement was skipped and any link holder got the
 * document data and the saved embed signature. The rule is now checked once,
 * before either loader runs, so nothing is loaded, no OPENED/VIEWED audit entry
 * is written and no saved signature is read for a refused view.
 *
 * A sign-in counts only when it is the user's own: a disabled account or a
 * device locked to in-person signing never counts (the tRPC middleware's rule).
 */
import { AppError, AppErrorCode } from '../../errors/app-error';
import { assertRecipientTokenAccess } from '../document/assert-recipient-token-access';
import { getInPersonLockId } from '../in-person/in-person-lock';

type EmbedAccessSession = { id: string; stInPersonSessionId?: string | null } | null;
type EmbedAccessUser = { id: number; disabled?: boolean } | null;

/** The user id that may count for the recipient's ACCESS rule, or undefined. */
export const getEmbedAccessUserId = async ({
  session,
  user,
  getLockId = getInPersonLockId,
}: {
  session: EmbedAccessSession;
  user: EmbedAccessUser;
  getLockId?: (session: { id: string; stInPersonSessionId?: string | null }) => Promise<string | null>;
}) => {
  if (!session || !user || user.disabled) {
    return undefined;
  }

  const lockId = await getLockId(session);

  return lockId ? undefined : user.id;
};

/** Whether this sign-in (or none) may open the embed signing page of the token. */
export const isEmbedRecipientAccessAllowed = async ({
  token,
  session,
  user,
}: {
  token: string;
  session: EmbedAccessSession;
  user: EmbedAccessUser;
}) => {
  const userId = await getEmbedAccessUserId({ session, user });

  try {
    await assertRecipientTokenAccess({ token, userId });

    return true;
  } catch (err) {
    if (AppError.parseError(err).code === AppErrorCode.UNAUTHORIZED) {
      return false;
    }

    throw err;
  }
};
