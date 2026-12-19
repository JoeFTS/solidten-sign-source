import { SolidTenNoticeTemplate } from '@documenso/email/templates/solidten-notice';
import { prisma } from '@documenso/prisma';
import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { createElement } from 'react';

import { getI18nInstance } from '../../../client-only/providers/i18n-server';
import { nameWithoutLinks } from '../../../constants/agent-oauth';
import { type AgentScope, normalizeAgentScopes } from '../../../constants/agent-token';
import { NEXT_PUBLIC_WEBAPP_URL } from '../../../constants/app';
import { withoutServiceAccounts } from '../../../server-only/email/deliverable-recipients';
import { getEmailContext } from '../../../server-only/email/get-email-context';
import { renderEmailWithI18N } from '../../../utils/render-email-with-i18n';
import type { JobRunIO } from '../../client/_internal/job';
import { runTaskAtMostOnce } from '../../client/at-most-once-task';
import type { TSendAgentConnectedEmailJobDefinition } from './send-agent-connected-email';

/** The names of the permissions, as on the consent page. */
const SCOPE_LABELS: Record<AgentScope, MessageDescriptor> = {
  read: msg`Read`,
  draft: msg`Prepare drafts`,
  remind: msg`Send reminders`,
  cancel: msg`Cancel documents`,
};

export const run = async ({ payload, io }: { payload: TSendAgentConnectedEmailJobDefinition; io: JobRunIO }) => {
  const connection = await prisma.agentToken.findFirst({
    where: { id: payload.agentTokenId, oauthClientId: { not: null }, revokedAt: null },
    select: { name: true, scopes: true, teamId: true, createdByUserId: true, team: { select: { name: true } } },
  });

  // Ended before the job ran: nothing to tell.
  if (!connection) {
    return;
  }

  const user = await prisma.user.findFirst({
    where: { id: connection.createdByUserId, disabled: false },
    select: { name: true, email: true },
  });

  if (!user) {
    return;
  }

  const { branding, emailLanguage, senderEmail, emailsDisabled, emailTransport } = await getEmailContext({
    emailType: 'INTERNAL',
    source: { type: 'team', teamId: connection.teamId },
  });

  const to = withoutServiceAccounts([{ name: user.name || '', address: user.email }]);

  if (emailsDisabled || to.length === 0) {
    return;
  }

  const i18n = await getI18nInstance(emailLanguage);
  // A program can choose its own name: nothing in it may become a link in this mail.
  const assistant = nameWithoutLinks(connection.name);
  const team = connection.team.name;
  const permissions = normalizeAgentScopes(connection.scopes)
    .map((scope) => i18n._(SCOPE_LABELS[scope]))
    .join(', ');
  const returnHost = payload.returnHost;

  const template = createElement(SolidTenNoticeTemplate, {
    heading: i18n._(msg`An assistant was connected to your account`),
    paragraphs: [
      i18n._(
        msg`"${assistant}" is now connected to the team "${team}" with your sign-in. Permissions: ${permissions}.`,
      ),
      returnHost
        ? i18n._(msg`After you pressed Allow, your browser went back to ${returnHost}.`)
        : i18n._(msg`After you pressed Allow, your browser went back to a program on your computer.`),
      i18n._(msg`It cannot send a document for signature and cannot sign.`),
      i18n._(
        msg`If you did not start this connection yourself, or another person sent you the link, end it now: open Security settings and press Disconnect.`,
      ),
    ],
    actionLabel: i18n._(msg`Open Security settings`),
    actionLink: `${NEXT_PUBLIC_WEBAPP_URL()}/settings/security`,
    assetBaseUrl: NEXT_PUBLIC_WEBAPP_URL(),
  });

  await runTaskAtMostOnce(io, 'send-agent-connected-email', async (markSending) => {
    const [html, text] = await Promise.all([
      renderEmailWithI18N(template, { lang: emailLanguage, branding }),
      renderEmailWithI18N(template, { lang: emailLanguage, branding, plainText: true }),
    ]);

    await markSending();

    await emailTransport.sendMail({
      to,
      from: senderEmail,
      subject: i18n._(msg`An assistant was connected to your Solid Ten Sign account`),
      html,
      text,
    });
  });
};
