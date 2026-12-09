import { ConfidentialLinkRequestEmailTemplate } from '@documenso/email/templates/st-confidential-link-request';
import { prisma } from '@documenso/prisma';
import { msg } from '@lingui/core/macro';
import { createElement } from 'react';

import { getI18nInstance } from '../../../client-only/providers/i18n-server';
import { NEXT_PUBLIC_WEBAPP_URL } from '../../../constants/app';
import { getEmailContext } from '../../../server-only/email/get-email-context';
import { openApprovalToken } from '../../../server-only/st-confidential-access/confidential-link-request';
import {
  CONFIDENTIAL_LINK_REQUEST_VALID_DAYS,
  hashApprovalToken,
  isConfidentialLinkRequestOpen,
} from '../../../server-only/st-confidential-access/confidential-link-request-rules';
import { getConfidentialLinkExpiresAt } from '../../../server-only/st-confidential-access/recipient-link-state';
import { canOwnerReachTeam } from '../../../server-only/team/reassign-envelopes-after-access-loss';
import { renderEmailWithI18N } from '../../../utils/render-email-with-i18n';
import type { JobRunIO } from '../../client/_internal/job';
import { runTaskAtMostOnce } from '../../client/at-most-once-task';
import type { TSendConfidentialLinkRequestEmailJobDefinition } from './send-confidential-link-request-email';

export const run = async ({
  payload,
  io,
}: {
  payload: TSendConfidentialLinkRequestEmailJobDefinition;
  io: JobRunIO;
}) => {
  const request = await prisma.confidentialLinkRequest.findUnique({
    where: { id: payload.requestId },
    select: {
      approvalTokenHash: true,
      approvedAt: true,
      expiresAt: true,
      approverUserId: true,
      recipient: {
        select: {
          id: true,
          name: true,
          email: true,
          envelope: {
            select: { id: true, title: true, teamId: true, deletedAt: true, completedAt: true, documentMeta: true },
          },
        },
      },
    },
  });

  if (!request || !isConfidentialLinkRequestOpen(request) || request.recipient.envelope.deletedAt) {
    return;
  }

  const token = openApprovalToken(payload.sealedToken);

  if (hashApprovalToken(token) !== request.approvalTokenHash) {
    throw new Error(`Confidential link request ${payload.requestId}: token does not match`);
  }

  const { recipient } = request;
  const { envelope } = recipient;

  // This row's email can never go out: it ends now, so once no row of the request is open the
  // recipient may ask again instead of waiting 7 days. The recipient's page said the same either
  // way when they asked.
  const closeUnsendableRow = async () => {
    const now = new Date();

    await prisma.confidentialLinkRequest.updateMany({
      where: { id: payload.requestId, approvedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
  };

  const approver = await prisma.user.findUnique({
    where: { id: request.approverUserId },
    select: { id: true, email: true, name: true, disabled: true },
  });

  // A turned-off account, or one that left the team, gets no content of that team's documents.
  if (!approver || approver.disabled || !(await canOwnerReachTeam({ userId: approver.id, teamId: envelope.teamId }))) {
    await closeUnsendableRow();
    return;
  }

  const { branding, emailLanguage, senderEmail, emailsDisabled, emailTransport } = await getEmailContext({
    emailType: 'RECIPIENT',
    source: { type: 'team', teamId: envelope.teamId },
    meta: envelope.documentMeta,
  });

  if (emailsDisabled) {
    await closeUnsendableRow();
    return;
  }

  const linkExpiresAt = await getConfidentialLinkExpiresAt({
    envelopeId: envelope.id,
    recipientId: recipient.id,
    completedAt: envelope.completedAt,
  });

  // The owner already resent the copy before this ran: the link works, so there is nothing to ask.
  if (linkExpiresAt && linkExpiresAt.getTime() > Date.now()) {
    await closeUnsendableRow();
    return;
  }

  const i18n = await getI18nInstance(emailLanguage);

  const template = createElement(ConfidentialLinkRequestEmailTemplate, {
    documentTitle: envelope.title,
    recipientName: recipient.name,
    recipientEmail: recipient.email,
    linkExpiredOn: linkExpiresAt ? i18n.date(linkExpiresAt, { dateStyle: 'medium' }) : '',
    reviewUrl: `${NEXT_PUBLIC_WEBAPP_URL()}/confidential-link/approve/${token}`,
    validDays: CONFIDENTIAL_LINK_REQUEST_VALID_DAYS,
    assetBaseUrl: NEXT_PUBLIC_WEBAPP_URL(),
  });

  const who = recipient.name || recipient.email;

  await runTaskAtMostOnce(io, 'send-confidential-link-request-email', async (markSending) => {
    const [html, text] = await Promise.all([
      renderEmailWithI18N(template, { lang: emailLanguage, branding }),
      renderEmailWithI18N(template, { lang: emailLanguage, branding, plainText: true }),
    ]);

    await markSending();

    await emailTransport.sendMail({
      to: { name: approver.name || '', address: approver.email },
      from: senderEmail,
      subject: i18n._(msg`${who} asked for a new link to "${envelope.title}"`),
      html,
      text,
    });
  });
};
