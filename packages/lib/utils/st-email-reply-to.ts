import { zEmail } from './zod';

type ResolveStReplyToOptions = {
  isReplyToSenderEnabled: boolean;
  /** The reply-to stored on the document (typed by a person or an API caller for this document). */
  documentReplyTo: string | null | undefined;
  /** The address of the user who owns the envelope, or null when that user may not be used. */
  senderEmail: string | null | undefined;
  /** The team setting, already merged with the organisation setting. */
  settingReplyTo: string | null | undefined;
};

/**
 * The Reply-To of an email about a document.
 *
 * Switch off: exactly the upstream rule (document value, else the setting), unchanged.
 * Switch on: document value, else the sender, else the setting, else none. Each candidate must be
 * one plain address with no whitespace, so a stored value can never add a header or a second address.
 */
export const resolveStReplyTo = ({
  isReplyToSenderEnabled,
  documentReplyTo,
  senderEmail,
  settingReplyTo,
}: ResolveStReplyToOptions): string | undefined => {
  if (!isReplyToSenderEnabled) {
    return documentReplyTo || settingReplyTo || undefined;
  }

  for (const candidate of [documentReplyTo, senderEmail, settingReplyTo]) {
    const address = toSafeHeaderEmail(candidate);

    if (address) {
      return address;
    }
  }

  return undefined;
};

export const toSafeHeaderEmail = (value: string | null | undefined): string | null => {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();

  if (!trimmed || /[\s\p{Cc}]/u.test(trimmed) || trimmed.length > 254) {
    return null;
  }

  return zEmail().safeParse(trimmed).success ? trimmed : null;
};

/**
 * The reply-to written into a NEW document's meta.
 *
 * Upstream copies the team setting into every new document, which would make it look "typed" and
 * hide the sender. With the switch on only a value given for this document is stored; the setting
 * is still applied when an email is sent (as the last fallback).
 */
export const resolveStInitialReplyTo = ({
  isReplyToSenderEnabled,
  givenReplyTo,
  settingReplyTo,
}: {
  isReplyToSenderEnabled: boolean;
  givenReplyTo: string | null | undefined;
  settingReplyTo: string | null;
}): string | null => {
  if (!isReplyToSenderEnabled) {
    return givenReplyTo ?? settingReplyTo;
  }

  return givenReplyTo || null;
};
