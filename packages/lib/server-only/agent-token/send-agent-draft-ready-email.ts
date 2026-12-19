import { StAgentDraftReadyTemplate } from '@documenso/email/templates/st-agent-draft-ready';
import { msg } from '@lingui/core/macro';
import { createElement } from 'react';

import { getI18nInstance } from '../../client-only/providers/i18n-server';
import { NEXT_PUBLIC_WEBAPP_URL } from '../../constants/app';
import { renderEmailWithI18N } from '../../utils/render-email-with-i18n';
import { getEmailContext } from '../email/get-email-context';

export type SendAgentDraftReadyEmailOptions = {
  teamId: number;
  to: { name: string | null; email: string };
  documentName: string;
  agentName: string;
  note: string | null;
  documentLink: string;
};

/**
 * Solid Ten Sign: emails the person behind an agent that a draft waits for review.
 * Returns false when the organisation has email turned off.
 */
export const sendAgentDraftReadyEmail = async ({
  teamId,
  to,
  documentName,
  agentName,
  note,
  documentLink,
}: SendAgentDraftReadyEmailOptions): Promise<boolean> => {
  const { branding, emailLanguage, senderEmail, emailsDisabled, emailTransport } = await getEmailContext({
    emailType: 'INTERNAL',
    source: { type: 'team', teamId },
  });

  if (emailsDisabled) {
    return false;
  }

  const template = createElement(StAgentDraftReadyTemplate, {
    documentName,
    agentName,
    note,
    documentLink,
    assetBaseUrl: NEXT_PUBLIC_WEBAPP_URL(),
  });

  const [html, text, i18n] = await Promise.all([
    renderEmailWithI18N(template, { lang: emailLanguage, branding }),
    renderEmailWithI18N(template, { lang: emailLanguage, branding, plainText: true }),
    getI18nInstance(emailLanguage),
  ]);

  await emailTransport.sendMail({
    to: { name: to.name || '', address: to.email },
    from: senderEmail,
    subject: i18n._(msg`Draft ready for review: "${documentName}"`),
    html,
    text,
  });

  return true;
};
