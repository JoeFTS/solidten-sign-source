/**
 * Solid Ten Sign (AUD-1): an attempt limit on the emailed access code.
 *
 * The code has six digits and about ten values are valid at any time, so it
 * must not be open to unlimited guesses. Every check first takes one attempt
 * from the recipient's budget in a single conditional UPDATE, so parallel or
 * batched guesses cannot pass the limit. A right code gives the budget back.
 * When the budget is used up, the code check is locked (an audit entry is
 * written) until a new code is requested.
 *
 * Solid Ten Sign (A2-6): a new code refills the per-code budget, and anyone with
 * the signing link can ask for a new code. So wrong codes are also counted per
 * recipient per UTC day, and a new code does not clear that count. Only time
 * (the next day) or a right code lowers it. When it is used up, the check is
 * refused until the next day and the sender sees the lock entry in the audit log.
 * When the sender sends the document to that recipient again, the day's count is
 * cleared (an audit entry says so), so a link holder cannot keep the real
 * recipient out.
 */
import { prisma } from '@documenso/prisma';

import { AppError, AppErrorCode } from '../../../errors/app-error';
import { DOCUMENT_AUDIT_LOG_TYPE } from '../../../types/document-audit-logs';
import type { ApiRequestMetadata, RequestMetadata } from '../../../universal/extract-request-metadata';
import { createDocumentAuditLogData } from '../../../utils/document-audit-logs';
import {
  consumeDailyQuota,
  getDailyQuotaBucket,
  getNextDailyQuotaReset,
  releaseDailyQuota,
} from '../../rate-limit/daily-quota';
import { getRetryAfterHeaders } from '../../rate-limit/rate-limit-middleware';
import { getEmailAccessCodeDailyLockedMessage } from './constants';
import { validateTwoFactorTokenFromEmail } from './validate-2fa-token-from-email';

export const EMAIL_ACCESS_CODE_MAX_ATTEMPTS = 5;

export const EMAIL_ACCESS_CODE_LOCKED_MESSAGE = 'Too many wrong codes. Request a new code and try again.';

/**
 * Solid Ten Sign (A2-6): wrong codes one recipient may enter in one UTC day, over
 * every code sent. Four full codes' worth: a real signer who mistypes a few times
 * never meets it; a guesser gets about 20 in a million chances a day.
 */
export const EMAIL_ACCESS_CODE_DAILY_MAX_WRONG = 20;

export const EMAIL_ACCESS_CODE_DAILY_ACTION = 'access-code.wrong-daily';

const EMAIL_ACCESS_CODE_DAILY_NOTICE_ACTION = 'access-code.wrong-daily-notice';

const getDailyKey = (recipientId: number) => `recipient:${recipientId}`;

type CheckEmailAccessCodeOptions = {
  recipient: { id: number; envelopeId: string; email: string; name: string };
  code: string;
  requestMetadata?: RequestMetadata;
};

/**
 * Whether the emailed access code is right. Throws TOO_MANY_REQUESTS when the
 * recipient has no attempts left.
 */
export const checkEmailAccessCodeWithLimit = async ({
  recipient,
  code,
  requestMetadata,
}: CheckEmailAccessCodeOptions): Promise<boolean> => {
  const dailyKey = getDailyKey(recipient.id);

  // A2-6: take one check from today's per-recipient budget first (atomic).
  const withinDaily = await consumeDailyQuota({
    action: EMAIL_ACCESS_CODE_DAILY_ACTION,
    key: dailyKey,
    max: EMAIL_ACCESS_CODE_DAILY_MAX_WRONG,
  });

  if (!withinDaily) {
    const reset = getNextDailyQuotaReset();
    const message = getEmailAccessCodeDailyLockedMessage(reset);

    throw new AppError(AppErrorCode.TOO_MANY_REQUESTS, {
      message,
      userMessage: message,
      statusCode: 429,
      headers: getRetryAfterHeaders(reset),
    });
  }

  const taken = await prisma.recipient.updateMany({
    where: { id: recipient.id, accessCodeFailedAttempts: { lt: EMAIL_ACCESS_CODE_MAX_ATTEMPTS } },
    data: { accessCodeFailedAttempts: { increment: 1 } },
  });

  if (taken.count === 0) {
    // No code was checked: give the daily check back.
    await releaseDailyQuota({ action: EMAIL_ACCESS_CODE_DAILY_ACTION, key: dailyKey });

    throw new AppError(AppErrorCode.TOO_MANY_REQUESTS, {
      message: EMAIL_ACCESS_CODE_LOCKED_MESSAGE,
      userMessage: EMAIL_ACCESS_CODE_LOCKED_MESSAGE,
      statusCode: 429,
    });
  }

  const isValid = await validateTwoFactorTokenFromEmail({
    envelopeId: recipient.envelopeId,
    email: recipient.email,
    code,
    window: 10, // 5 minutes worth of tokens
  });

  if (isValid) {
    await prisma.recipient.update({
      where: { id: recipient.id },
      data: { accessCodeFailedAttempts: 0 },
    });

    // A right code is not a wrong code: give the daily check back.
    await releaseDailyQuota({ action: EMAIL_ACCESS_CODE_DAILY_ACTION, key: dailyKey });

    return true;
  }

  await writeLockEntryOnce({ recipient, requestMetadata });
  await writeDailyLockEntryOnce({ recipient, requestMetadata });

  return false;
};

/**
 * Writes the lock entry once per lock. A conditional update moves the counter
 * one past the limit, so only one of several parallel guesses writes it.
 */
const writeLockEntryOnce = async ({
  recipient,
  requestMetadata,
}: Pick<CheckEmailAccessCodeOptions, 'recipient' | 'requestMetadata'>) => {
  const marked = await prisma.recipient.updateMany({
    where: { id: recipient.id, accessCodeFailedAttempts: EMAIL_ACCESS_CODE_MAX_ATTEMPTS },
    data: { accessCodeFailedAttempts: EMAIL_ACCESS_CODE_MAX_ATTEMPTS + 1 },
  });

  if (marked.count === 0) {
    return;
  }

  await prisma.documentAuditLog.create({
    data: createDocumentAuditLogData({
      type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_ACCESS_AUTH_2FA_LOCKED,
      envelopeId: recipient.envelopeId,
      requestMetadata,
      data: {
        recipientId: recipient.id,
        recipientName: recipient.name,
        recipientEmail: recipient.email,
        failedAttempts: EMAIL_ACCESS_CODE_MAX_ATTEMPTS,
      },
    }),
  });
};

/**
 * A2-6: when today's wrong codes reach the daily limit, write the lock entry
 * once that day, so the sender can see it and help the signer.
 */
const writeDailyLockEntryOnce = async ({
  recipient,
  requestMetadata,
}: Pick<CheckEmailAccessCodeOptions, 'recipient' | 'requestMetadata'>) => {
  const row = await prisma.rateLimit.findUnique({
    where: {
      key_action_bucket: {
        key: getDailyKey(recipient.id),
        action: EMAIL_ACCESS_CODE_DAILY_ACTION,
        bucket: getDailyQuotaBucket(),
      },
    },
    select: { count: true },
  });

  if (!row || row.count < EMAIL_ACCESS_CODE_DAILY_MAX_WRONG) {
    return;
  }

  // A flag with a budget of one per day: only the first caller writes the entry.
  const isFirst = await consumeDailyQuota({
    action: EMAIL_ACCESS_CODE_DAILY_NOTICE_ACTION,
    key: getDailyKey(recipient.id),
    max: 1,
  });

  if (!isFirst) {
    return;
  }

  await prisma.documentAuditLog.create({
    data: createDocumentAuditLogData({
      type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_ACCESS_AUTH_2FA_LOCKED,
      envelopeId: recipient.envelopeId,
      requestMetadata,
      data: {
        recipientId: recipient.id,
        recipientName: recipient.name,
        recipientEmail: recipient.email,
        failedAttempts: EMAIL_ACCESS_CODE_DAILY_MAX_WRONG,
      },
    }),
  });
};

/**
 * A new code was sent: the recipient gets a full set of attempts for that code
 * again. The daily count (A2-6) stays.
 */
export const resetEmailAccessCodeAttempts = async (recipientId: number) => {
  await prisma.recipient.update({
    where: { id: recipientId },
    data: { accessCodeFailedAttempts: 0 },
  });
};

type ClearEmailAccessCodeDailyBlockOptions = {
  recipient: { id: number; envelopeId: string; email: string; name: string };
  requestMetadata: ApiRequestMetadata;
};

/**
 * A2-6: the sender sent the document to this recipient again (resend or remind), so
 * the sender vouches for the person: clear today's wrong-code count. Writes an audit
 * entry when there was a count to clear. Returns the number of wrong codes cleared.
 */
export const clearEmailAccessCodeDailyBlock = async ({
  recipient,
  requestMetadata,
}: ClearEmailAccessCodeDailyBlockOptions) => {
  const key = getDailyKey(recipient.id);
  const bucket = getDailyQuotaBucket();

  const row = await prisma.rateLimit.findUnique({
    where: { key_action_bucket: { key, action: EMAIL_ACCESS_CODE_DAILY_ACTION, bucket } },
    select: { count: true },
  });

  if (!row || row.count <= 0) {
    return 0;
  }

  await prisma.rateLimit.deleteMany({
    where: { key, bucket, action: { in: [EMAIL_ACCESS_CODE_DAILY_ACTION, EMAIL_ACCESS_CODE_DAILY_NOTICE_ACTION] } },
  });

  await prisma.documentAuditLog.create({
    data: createDocumentAuditLogData({
      type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_ACCESS_AUTH_2FA_UNLOCKED,
      envelopeId: recipient.envelopeId,
      metadata: requestMetadata,
      data: {
        recipientId: recipient.id,
        recipientName: recipient.name,
        recipientEmail: recipient.email,
        clearedAttempts: row.count,
      },
    }),
  });

  return row.count;
};
