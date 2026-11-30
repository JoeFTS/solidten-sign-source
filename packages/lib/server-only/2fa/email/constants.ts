export const TWO_FACTOR_EMAIL_EXPIRATION_MINUTES = 5;

/**
 * Solid Ten Sign (A2-6): the refusal when a recipient has used up today's wrong
 * emailed codes. Shared with the signing dialogs, which show it as it is.
 */
const EMAIL_ACCESS_CODE_DAILY_LOCKED_PREFIX = 'Too many wrong codes today.';

const HOUR_MS = 60 * 60 * 1000;

/**
 * The refusal with the time left until the block ends (the next 00:00 UTC). Said as a
 * span, because "tomorrow" is wrong for most of our signers (00:00 UTC is the afternoon
 * in the US).
 */
export const getEmailAccessCodeDailyLockedMessage = (reset: Date, now = Date.now()) => {
  const leftMs = Math.max(0, reset.getTime() - now);
  const hours = Math.ceil(leftMs / HOUR_MS);
  const minutes = Math.max(1, Math.ceil(leftMs / 60000));
  const span =
    leftMs >= HOUR_MS ? (hours === 1 ? '1 hour' : `${hours} hours`) : minutes === 1 ? '1 minute' : `${minutes} minutes`;

  return `${EMAIL_ACCESS_CODE_DAILY_LOCKED_PREFIX} Try again in ${span}, or ask the sender to send the document to you again.`;
};

/** Whether a refusal is the daily block (the dialogs then show it as it is). */
export const isEmailAccessCodeDailyLockedMessage = (message: string | undefined) =>
  Boolean(message?.startsWith(EMAIL_ACCESS_CODE_DAILY_LOCKED_PREFIX));
