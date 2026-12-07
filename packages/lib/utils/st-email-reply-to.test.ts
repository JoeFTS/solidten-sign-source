import { describe, expect, it } from 'vitest';

import { resolveStInitialReplyTo, resolveStReplyTo, toSafeHeaderEmail } from './st-email-reply-to';

const typed = 'typed@example.com';
const sender = 'carl.sample@example.com';
const setting = 'team@example.com';

describe('Solid Ten Sign: Reply-To of an email about a document', () => {
  it('switch on: typed, then sender, then setting, then none', () => {
    const on = { isReplyToSenderEnabled: true };

    expect(resolveStReplyTo({ ...on, documentReplyTo: typed, senderEmail: sender, settingReplyTo: setting })).toBe(
      typed,
    );
    expect(resolveStReplyTo({ ...on, documentReplyTo: null, senderEmail: sender, settingReplyTo: setting })).toBe(
      sender,
    );
    expect(resolveStReplyTo({ ...on, documentReplyTo: '', senderEmail: null, settingReplyTo: setting })).toBe(setting);
    expect(resolveStReplyTo({ ...on, documentReplyTo: null, senderEmail: null, settingReplyTo: null })).toBeUndefined();
  });

  it('switch off: exactly the upstream rule, the sender is never used', () => {
    const off = { isReplyToSenderEnabled: false };

    expect(resolveStReplyTo({ ...off, documentReplyTo: typed, senderEmail: sender, settingReplyTo: setting })).toBe(
      typed,
    );
    expect(resolveStReplyTo({ ...off, documentReplyTo: null, senderEmail: sender, settingReplyTo: setting })).toBe(
      setting,
    );
    expect(
      resolveStReplyTo({ ...off, documentReplyTo: null, senderEmail: sender, settingReplyTo: null }),
    ).toBeUndefined();
  });

  it('switch on: a value that could add a header or a second address is skipped, not sent', () => {
    const resolved = resolveStReplyTo({
      isReplyToSenderEnabled: true,
      documentReplyTo: 'a@example.com\r\nBcc: victim@example.com',
      senderEmail: 'b@example.com, c@example.com',
      settingReplyTo: setting,
    });

    expect(resolved).toBe(setting);
  });

  it('accepts one plain address and refuses line breaks, spaces, lists and display names', () => {
    expect(toSafeHeaderEmail(' carl.sample@example.com ')).toBe('carl.sample@example.com');
    expect(toSafeHeaderEmail('a@example.com\nBcc: x@example.com')).toBeNull();
    expect(toSafeHeaderEmail('a@example.com\u2028x')).toBeNull();
    expect(toSafeHeaderEmail('a b@example.com')).toBeNull();
    expect(toSafeHeaderEmail('a@example.com,b@example.com')).toBeNull();
    expect(toSafeHeaderEmail('Carl <a@example.com>')).toBeNull();
    expect(toSafeHeaderEmail(`${'a'.repeat(250)}@example.com`)).toBeNull();
  });
});

describe('Solid Ten Sign: the reply-to stored on a new document', () => {
  it('switch on: only a value given for this document is stored, never the team setting', () => {
    expect(
      resolveStInitialReplyTo({ isReplyToSenderEnabled: true, givenReplyTo: undefined, settingReplyTo: setting }),
    ).toBeNull();
    expect(
      resolveStInitialReplyTo({ isReplyToSenderEnabled: true, givenReplyTo: null, settingReplyTo: setting }),
    ).toBeNull();
    expect(
      resolveStInitialReplyTo({ isReplyToSenderEnabled: true, givenReplyTo: typed, settingReplyTo: setting }),
    ).toBe(typed);
  });

  it('switch off: the team setting is copied in as before', () => {
    expect(
      resolveStInitialReplyTo({ isReplyToSenderEnabled: false, givenReplyTo: undefined, settingReplyTo: setting }),
    ).toBe(setting);
    expect(
      resolveStInitialReplyTo({ isReplyToSenderEnabled: false, givenReplyTo: typed, settingReplyTo: setting }),
    ).toBe(typed);
  });
});
