import { prisma } from '@documenso/prisma';
import { SigningStatus } from '@prisma/client';

import { shouldUseSecureCookies } from '../../constants/auth';
import { DOCUMENT_AUDIT_LOG_TYPE } from '../../types/document-audit-logs';
import type { RequestMetadata } from '../../universal/extract-request-metadata';
import { createDocumentAuditLogData } from '../../utils/document-audit-logs';
import { logger } from '../../utils/logger';
import { readLinkOnly } from '../../utils/st-link-only';
import { CONFIDENTIAL_ACCESS_GRANT_MINUTES, createConfidentialAccessCookieValue } from './confidential-access-rules';
import { getConfidentialAccessCookieNameForApp, getConfidentialAccessKey } from './recipient-link-state';

/**
 * Solid Ten Sign: the recipient who has just completed their part of a confidential document may
 * open the signed copy in that same browser for 30 minutes without the emailed code (the last
 * signer then reaches the download on /complete). The code stays for coming back later.
 *
 * Call only after this request itself completed the recipient: a retry that answers "already
 * signed" must never grant, or anyone holding the link could get the copy by calling it again.
 * Appends the cookie to `resHeaders`; a failure is logged and the signing still stands.
 */
export const appendConfidentialSigningGrant = async ({
  token,
  requestMetadata,
  resHeaders,
}: {
  token: string;
  requestMetadata: RequestMetadata;
  resHeaders: Headers | undefined;
}) => {
  if (!resHeaders) {
    return;
  }

  try {
    const recipient = await prisma.recipient.findFirst({
      where: { token, signingStatus: SigningStatus.SIGNED },
      select: {
        id: true,
        name: true,
        email: true,
        envelopeId: true,
        envelope: { select: { deletedAt: true, documentMeta: { select: { emailSettings: true } } } },
      },
    });

    if (
      !recipient ||
      recipient.envelope.deletedAt ||
      readLinkOnly(recipient.envelope.documentMeta?.emailSettings) !== true
    ) {
      return;
    }

    const expiresAt = new Date(Date.now() + CONFIDENTIAL_ACCESS_GRANT_MINUTES * 60 * 1000);

    await prisma.documentAuditLog.create({
      data: createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CONFIDENTIAL_ACCESS_GRANTED,
        envelopeId: recipient.envelopeId,
        user: { email: recipient.email, name: recipient.name },
        requestMetadata,
        data: {
          recipientId: recipient.id,
          recipientName: recipient.name,
          recipientEmail: recipient.email,
          accessUntil: expiresAt.toISOString(),
          grantedBy: 'SIGNING',
        },
      }),
    });

    const value = createConfidentialAccessCookieValue({ key: getConfidentialAccessKey(), token, expiresAt });

    const cookie = [
      `${getConfidentialAccessCookieNameForApp(token)}=${value}`,
      `Max-Age=${CONFIDENTIAL_ACCESS_GRANT_MINUTES * 60}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      ...(shouldUseSecureCookies() ? ['Secure'] : []),
    ].join('; ');

    resHeaders.append('Set-Cookie', cookie);
  } catch (error) {
    logger.error({ msg: 'Confidential access after signing could not be granted', error });
  }
};
