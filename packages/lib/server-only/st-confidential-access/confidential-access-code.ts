import { ConfidentialAccessCodeEmailTemplate } from '@documenso/email/templates/st-confidential-access-code';
import { prisma } from '@documenso/prisma';
import { msg } from '@lingui/core/macro';
import { createElement } from 'react';

import { getI18nInstance } from '../../client-only/providers/i18n-server';
import { NEXT_PUBLIC_WEBAPP_URL } from '../../constants/app';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { DOCUMENT_AUDIT_LOG_TYPE } from '../../types/document-audit-logs';
import type { RequestMetadata } from '../../universal/extract-request-metadata';
import { createDocumentAuditLogData } from '../../utils/document-audit-logs';
import { renderEmailWithI18N } from '../../utils/render-email-with-i18n';
import { assertRecipientTokenAccess } from '../document/assert-recipient-token-access';
import { getEmailContext } from '../email/get-email-context';
import { assertSenderNotDisabled } from '../user/assert-user-not-disabled';
import {
  CONFIDENTIAL_ACCESS_GRANT_MINUTES,
  CONFIDENTIAL_CODE_MAX_ATTEMPTS,
  CONFIDENTIAL_CODE_RESEND_COOLDOWN_SECONDS,
  CONFIDENTIAL_CODE_VALID_MINUTES,
  createConfidentialAccessCookieValue,
  generateConfidentialCode,
  hashConfidentialCode,
  isSameHash,
} from './confidential-access-rules';
import { getConfidentialAccessKey, getRecipientLinkState } from './recipient-link-state';

type ConfidentialCodeRequest = {
  token: string;
  /** A browser sign-in (not one held for in-person signing), for recipients whose access needs an account. */
  userId?: number;
  cookieHeader?: string | null;
  requestMetadata: RequestMetadata;
};

const getCodeRequiredState = async ({
  token,
  userId,
  cookieHeader,
}: Pick<ConfidentialCodeRequest, 'token' | 'userId' | 'cookieHeader'>) => {
  const linkState = await getRecipientLinkState({ token, userId, cookieHeader });

  // Every other state (open, closed, unknown) has no use for a code. One answer for all of them,
  // so the endpoint says nothing about the document that the page would not.
  if (linkState.state !== 'CODE_REQUIRED') {
    throw new AppError(AppErrorCode.INVALID_REQUEST, { message: 'No code is needed for this link.', statusCode: 400 });
  }

  // The same gates as the signing page: an account-only recipient signs in first, and a disabled
  // sender's documents send nothing.
  await assertRecipientTokenAccess({ token, userId });
  await assertSenderNotDisabled({ userId: linkState.senderUserId });

  return linkState;
};

export type SendConfidentialCodeResult = { status: 'SENT' } | { status: 'COOLDOWN'; retryAfterSeconds: number };

/**
 * Emails a new code to the recipient's own address and replaces any earlier code. At most one
 * code per CONFIDENTIAL_CODE_RESEND_COOLDOWN_SECONDS, so reloading the page sends nothing new.
 */
export const sendConfidentialAccessCode = async ({
  token,
  userId,
  cookieHeader,
  requestMetadata,
}: ConfidentialCodeRequest): Promise<SendConfidentialCodeResult> => {
  const linkState = await getCodeRequiredState({ token, userId, cookieHeader });
  const { recipient } = linkState;

  const { branding, emailLanguage, senderEmail, replyToEmail, emailTransport, emailsDisabled } = await getEmailContext({
    emailType: 'RECIPIENT',
    source: { type: 'team', teamId: linkState.teamId },
    meta: (await prisma.envelope.findUnique({ where: { id: recipient.envelopeId }, select: { documentMeta: true } }))
      ?.documentMeta,
  });

  if (!linkState.canEmailCode || emailsDisabled) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'This recipient has no address we can email.',
      statusCode: 400,
    });
  }

  const now = new Date();
  const cooldownStart = new Date(now.getTime() - CONFIDENTIAL_CODE_RESEND_COOLDOWN_SECONDS * 1000);
  const code = generateConfidentialCode();
  const codeHash = hashConfidentialCode({ key: getConfidentialAccessKey(), recipientId: recipient.id, code });
  const expiresAt = new Date(now.getTime() + CONFIDENTIAL_CODE_VALID_MINUTES * 60 * 1000);

  // One statement claims the send: it writes only when there is no code yet or the last one is
  // older than the cooldown, so two tabs opening at once send one email.
  const claimed = await prisma.$executeRaw`
    INSERT INTO "ConfidentialAccessCode" ("recipientId", "envelopeId", "codeHash", "failedAttempts", "sentAt", "expiresAt")
    VALUES (${recipient.id}, ${recipient.envelopeId}, ${codeHash}, 0, ${now}, ${expiresAt})
    ON CONFLICT ("recipientId") DO UPDATE
      SET "envelopeId" = EXCLUDED."envelopeId", "codeHash" = EXCLUDED."codeHash", "failedAttempts" = 0,
          "sentAt" = EXCLUDED."sentAt", "expiresAt" = EXCLUDED."expiresAt"
      WHERE "ConfidentialAccessCode"."sentAt" <= ${cooldownStart}
  `;

  if (claimed === 0) {
    const existing = await prisma.confidentialAccessCode.findUnique({
      where: { recipientId: recipient.id },
      select: { sentAt: true },
    });

    const elapsed = existing ? Math.floor((now.getTime() - existing.sentAt.getTime()) / 1000) : 0;

    return {
      status: 'COOLDOWN',
      retryAfterSeconds: Math.max(1, CONFIDENTIAL_CODE_RESEND_COOLDOWN_SECONDS - elapsed),
    };
  }

  const i18n = await getI18nInstance(emailLanguage);
  const template = createElement(ConfidentialAccessCodeEmailTemplate, {
    documentTitle: linkState.envelopeTitle,
    code,
    userName: recipient.name,
    expiresInMinutes: CONFIDENTIAL_CODE_VALID_MINUTES,
    assetBaseUrl: NEXT_PUBLIC_WEBAPP_URL(),
  });

  const [html, text] = await Promise.all([
    renderEmailWithI18N(template, { lang: emailLanguage, branding }),
    renderEmailWithI18N(template, { lang: emailLanguage, branding, plainText: true }),
  ]);

  try {
    await emailTransport.sendMail({
      to: { address: recipient.email, name: recipient.name },
      from: senderEmail,
      replyTo: replyToEmail,
      subject: i18n._(msg`Your code for ${linkState.envelopeTitle}`),
      html,
      text,
    });
  } catch (error) {
    // The code never arrived: let the recipient ask again at once.
    await prisma.confidentialAccessCode.deleteMany({ where: { recipientId: recipient.id, codeHash } });

    throw error;
  }

  await prisma.documentAuditLog.create({
    data: createDocumentAuditLogData({
      type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_CODE_SENT,
      envelopeId: recipient.envelopeId,
      user: { email: recipient.email, name: recipient.name },
      requestMetadata,
      data: {
        recipientId: recipient.id,
        recipientName: recipient.name,
        recipientEmail: recipient.email,
        expiresAt: expiresAt.toISOString(),
      },
    }),
  });

  return { status: 'SENT' };
};

export type VerifyConfidentialCodeResult =
  | { status: 'GRANTED'; cookieValue: string; expiresAt: Date }
  | { status: 'WRONG'; attemptsLeft: number }
  | { status: 'NEW_CODE_NEEDED' };

/**
 * Checks a code. The attempt is counted before the comparison, in one conditional update, so
 * parallel guesses cannot pass the limit of five. A right code is used up at once.
 */
export const verifyConfidentialAccessCode = async ({
  token,
  code,
  userId,
  cookieHeader,
  requestMetadata,
}: ConfidentialCodeRequest & { code: string }): Promise<VerifyConfidentialCodeResult> => {
  const { recipient } = await getCodeRequiredState({ token, userId, cookieHeader });

  // Counts the try and reads the code it was counted against in one statement, so a new code sent
  // in between cannot be checked by a try that was never counted.
  const [row] = await prisma.$queryRaw<{ codeHash: string; failedAttempts: number }[]>`
    UPDATE "ConfidentialAccessCode"
    SET "failedAttempts" = "failedAttempts" + 1
    WHERE "recipientId" = ${recipient.id}
      AND "failedAttempts" < ${CONFIDENTIAL_CODE_MAX_ATTEMPTS}
      AND "expiresAt" > NOW()
    RETURNING "codeHash", "failedAttempts"
  `;

  if (!row) {
    return { status: 'NEW_CODE_NEEDED' };
  }

  const expected = hashConfidentialCode({ key: getConfidentialAccessKey(), recipientId: recipient.id, code });
  const auditBase = {
    recipientId: recipient.id,
    recipientName: recipient.name,
    recipientEmail: recipient.email,
  };

  if (/^\d{6}$/.test(code) && isSameHash(row.codeHash, expected)) {
    const used = await prisma.confidentialAccessCode.deleteMany({
      where: { recipientId: recipient.id, codeHash: row.codeHash },
    });

    if (used.count === 0) {
      return { status: 'NEW_CODE_NEEDED' };
    }

    const expiresAt = new Date(Date.now() + CONFIDENTIAL_ACCESS_GRANT_MINUTES * 60 * 1000);

    await prisma.documentAuditLog.create({
      data: createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_ACCESS_GRANTED,
        envelopeId: recipient.envelopeId,
        user: { email: recipient.email, name: recipient.name },
        requestMetadata,
        data: { ...auditBase, accessUntil: expiresAt.toISOString() },
      }),
    });

    return {
      status: 'GRANTED',
      cookieValue: createConfidentialAccessCookieValue({ key: getConfidentialAccessKey(), token, expiresAt }),
      expiresAt,
    };
  }

  await prisma.documentAuditLog.create({
    data: createDocumentAuditLogData({
      type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_CODE_FAILED,
      envelopeId: recipient.envelopeId,
      user: { email: recipient.email, name: recipient.name },
      requestMetadata,
      data: { ...auditBase, failedAttempts: row.failedAttempts, maxAttempts: CONFIDENTIAL_CODE_MAX_ATTEMPTS },
    }),
  });

  const attemptsLeft = Math.max(0, CONFIDENTIAL_CODE_MAX_ATTEMPTS - row.failedAttempts);

  return attemptsLeft === 0 ? { status: 'NEW_CODE_NEEDED' } : { status: 'WRONG', attemptsLeft };
};
