import { describe, expect, it } from 'vitest';

import {
  EMAIL_LINK_IN_PERSON_LOCKED,
  getEmailLinkPageErrorStep,
  getSignedInEmailForLinkPage,
  isAccountSwitchUnconfirmed,
  maskEmailForSignInLink,
} from './email-link-account-switch';

describe('email-link account switch (A2-26)', () => {
  it('masks the link account', () => {
    expect(maskEmailForSignInLink('bob.smith@example.com')).toBe('b***@example.com');
    expect(maskEmailForSignInLink('nobody')).toBe('***');
  });

  it('refuses a link of another account unless the person chose to switch', () => {
    expect(isAccountSwitchUnconfirmed({ currentUserId: 1, linkUserId: 2 })).toBe(true);
    expect(isAccountSwitchUnconfirmed({ currentUserId: 1, linkUserId: 2, confirmSwitch: false })).toBe(true);
    expect(isAccountSwitchUnconfirmed({ currentUserId: 1, linkUserId: 2, confirmSwitch: true })).toBe(false);
  });

  it('allows the link when nobody or the same account is signed in', () => {
    expect(isAccountSwitchUnconfirmed({ currentUserId: null, linkUserId: 2 })).toBe(false);
    expect(isAccountSwitchUnconfirmed({ currentUserId: 2, linkUserId: 2 })).toBe(false);
  });

  it('shows the other signed-in account only when it is not the link account', () => {
    expect(getSignedInEmailForLinkPage({ currentUser: { id: 1, email: 'a@x.test' }, linkUserId: 2 })).toBe('a@x.test');
    expect(getSignedInEmailForLinkPage({ currentUser: { id: 2, email: 'b@x.test' }, linkUserId: 2 })).toBeNull();
    expect(getSignedInEmailForLinkPage({ currentUser: null, linkUserId: 2 })).toBeNull();
  });

  it('says "does not work" only for a link the server calls not valid (review note)', () => {
    expect(getEmailLinkPageErrorStep('INVALID_TOKEN')).toBe('invalid');
    expect(getEmailLinkPageErrorStep('TOO_MANY_REQUESTS')).toBe('busy');
    expect(getEmailLinkPageErrorStep(EMAIL_LINK_IN_PERSON_LOCKED)).toBe('locked');
    expect(getEmailLinkPageErrorStep('UNKNOWN_ERROR')).toBe('error');
    expect(getEmailLinkPageErrorStep(undefined)).toBe('error');
  });
});
