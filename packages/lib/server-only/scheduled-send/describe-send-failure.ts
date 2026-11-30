import { AppError } from '../../errors/app-error';
import { isDatabaseUnavailableError, isRawDatabaseError } from '../../errors/database-error-kind';

/**
 * Solid Ten Sign (A2-40): the reason a failed scheduled send gives in the audit log, on the
 * schedule row and in the owner's email. Plain words only.
 *
 * - A database error (Prisma's text names the query, tables and Postgres internals): a fixed
 *   message. The raw error goes to the server log only.
 * - The app's own refusal (an AppError such as a missing signature field or too many
 *   recipients): its message, because the owner must act on it.
 * - Anything else: a fixed message.
 */
export const SCHEDULED_SEND_DATABASE_UNAVAILABLE_REASON =
  'The database could not take the send at that moment. Schedule it again or send it now.';
export const SCHEDULED_SEND_UNKNOWN_FAILURE_REASON = 'The send could not be completed. Try again.';

const MAX_REASON_LENGTH = 500;

export const describeScheduledSendFailure = (err: unknown) => {
  if (isDatabaseUnavailableError(err)) {
    return SCHEDULED_SEND_DATABASE_UNAVAILABLE_REASON;
  }

  if (isRawDatabaseError(err)) {
    return SCHEDULED_SEND_UNKNOWN_FAILURE_REASON;
  }

  if (err instanceof AppError) {
    const message = err.userMessage || err.message;

    return message ? message.slice(0, MAX_REASON_LENGTH) : SCHEDULED_SEND_UNKNOWN_FAILURE_REASON;
  }

  return SCHEDULED_SEND_UNKNOWN_FAILURE_REASON;
};
