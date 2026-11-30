/**
 * Solid Ten Sign (A2-26): an emailed sign-in link never swaps the signed-in
 * account silently.
 *
 * Opening someone else's link (sent on purpose, or forwarded) used to replace
 * the current sign-in with the link's account without a word: the person then
 * works, uploads and signs in an account that is not theirs. The page now names
 * the link's account (masked), and when a different account is signed in on this
 * browser the server refuses the link until the person chooses to switch. The
 * refusal does not use up the link.
 *
 * A2-18 / A2-26 review: a device locked to in-person signing holds the host's
 * sign-in. The link page must not show the host's email there, and a link must
 * not replace the host's sign-in on that device: both routes refuse with
 * IN_PERSON_DEVICE_LOCKED.
 */

export const EMAIL_LINK_ACCOUNT_SWITCH_REQUIRED = 'ACCOUNT_SWITCH_REQUIRED';

export const EMAIL_LINK_ACCOUNT_SWITCH_MESSAGE =
  'Another account is signed in on this browser. Choose to switch accounts to use this link.';

/** "b***@example.com": enough for the owner to recognise, not a full address. */
export const maskEmailForSignInLink = (email: string) => {
  const at = email.lastIndexOf('@');

  if (at <= 0) {
    return '***';
  }

  return `${email.slice(0, 1)}***${email.slice(at)}`;
};

/**
 * Whether the link must be refused: a different account is signed in on this
 * browser and the person did not choose to switch.
 */
export const isAccountSwitchUnconfirmed = ({
  currentUserId,
  linkUserId,
  confirmSwitch,
}: {
  currentUserId: number | null | undefined;
  linkUserId: number;
  confirmSwitch?: boolean;
}) => Boolean(currentUserId) && currentUserId !== linkUserId && confirmSwitch !== true;

export const EMAIL_LINK_IN_PERSON_LOCKED = 'IN_PERSON_DEVICE_LOCKED';

export const EMAIL_LINK_IN_PERSON_LOCKED_MESSAGE =
  'This device is in use for in-person signing. Open the sign-in link on another device.';

/**
 * The other account signed in on this browser, as the link page may show it: in full
 * (it is the caller's own sign-in), or null when it is the link's own account.
 */
export const getSignedInEmailForLinkPage = ({
  currentUser,
  linkUserId,
}: {
  currentUser: { id: number; email: string } | null;
  linkUserId: number;
}) => (currentUser && currentUser.id !== linkUserId ? currentUser.email : null);

export type EmailLinkPageErrorStep = 'invalid' | 'busy' | 'locked' | 'error';

/**
 * Which message the link page shows for a refusal. Only a link the server says is not
 * valid gets "This link does not work"; a rate limit or a passing fault keeps the link.
 */
export const getEmailLinkPageErrorStep = (code: string | undefined): EmailLinkPageErrorStep => {
  if (code === 'INVALID_TOKEN') {
    return 'invalid';
  }

  if (code === 'TOO_MANY_REQUESTS') {
    return 'busy';
  }

  if (code === EMAIL_LINK_IN_PERSON_LOCKED) {
    return 'locked';
  }

  return 'error';
};
