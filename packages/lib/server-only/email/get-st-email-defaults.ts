import { prisma } from '@documenso/prisma';
import type { I18n } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { OrganisationType, RecipientRole } from '@prisma/client';

import { getI18nInstance } from '../../client-only/providers/i18n-server';
import { RECIPIENT_ROLES_DESCRIPTION } from '../../constants/recipient-roles';
import { isStReplyToSenderEnabled } from '../../constants/st-email-defaults';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { toSafeHeaderEmail } from '../../utils/st-email-reply-to';
import { getStBuiltInSubjectWithTitle } from '../../utils/st-email-subject';
import { getEnvelopeWhereInput } from '../envelope/get-envelope-by-id';
import { getTeamSettings } from '../team/get-team-settings';
import { findStEnvelopeSender } from './st-envelope-sender';

type GetStEmailDefaultsOptions = {
  userId: number;
  teamId: number;
  envelopeId: string;
};

/**
 * What the Send dialog shows as the starting values for an envelope the caller may see: the
 * sender's address (switch on), the team's standard subject and message as raw templates, and the
 * built-in text a signer would get when neither the document nor the team has one.
 */
export const getStEmailDefaults = async ({ userId, teamId, envelopeId }: GetStEmailDefaultsOptions) => {
  const { envelopeWhereInput } = await getEnvelopeWhereInput({
    id: { type: 'envelopeId', id: envelopeId },
    type: null,
    userId,
    teamId,
  });

  const envelope = await prisma.envelope.findFirst({
    where: envelopeWhereInput,
    select: {
      id: true,
      title: true,
      teamId: true,
      documentMeta: { select: { language: true } },
      team: { select: { name: true, organisation: { select: { type: true } } } },
    },
  });

  if (!envelope) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Envelope not found' });
  }

  const [settings, user] = await Promise.all([
    getTeamSettings({ teamId: envelope.teamId }),
    prisma.user.findFirstOrThrow({ where: { id: userId }, select: { name: true, email: true } }),
  ]);

  const isReplyToSenderEnabled = isStReplyToSenderEnabled();

  const sender = isReplyToSenderEnabled
    ? await findStEnvelopeSender({ teamId: envelope.teamId, envelopeId: envelope.id })
    : null;

  const i18n = await getI18nInstance(envelope.documentMeta?.language || settings.documentLanguage);

  const builtIn = buildStBuiltInPreview({
    i18n,
    documentTitle: envelope.title,
    teamName: envelope.team.name,
    inviterName: user.name || user.email,
    isOrganisation: envelope.team.organisation.type === OrganisationType.ORGANISATION,
    includeSenderDetails: settings.includeSenderDetails,
  });

  return {
    isReplyToSenderEnabled,
    senderReplyTo: toSafeHeaderEmail(sender?.email),
    standardSubject: settings.stEmailSubject,
    standardMessage: settings.stEmailMessage,
    builtInSubject: builtIn.subject,
    builtInMessage: builtIn.message,
  };
};

type BuildStBuiltInPreviewOptions = {
  i18n: I18n;
  documentTitle: string;
  teamName: string;
  inviterName: string;
  isOrganisation: boolean;
  includeSenderDetails: boolean;
};

// The texts a SIGNER gets from send-signing-email.handler.ts when nothing is set (same message ids,
// so the translations match). Self-signers and direct templates get their own variants there.
const buildStBuiltInPreview = ({
  i18n,
  documentTitle,
  teamName,
  inviterName,
  isOrganisation,
  includeSenderDetails,
}: BuildStBuiltInPreviewOptions) => {
  const actionVerb = i18n._(RECIPIENT_ROLES_DESCRIPTION[RecipientRole.SIGNER].actionVerb).toLowerCase();

  const fallbackSubject = isOrganisation
    ? i18n._(msg`${teamName} invited you to ${actionVerb} a document`)
    : i18n._(msg`Please ${actionVerb} this document`);

  const subject =
    getStBuiltInSubjectWithTitle({
      i18n,
      actionVerb,
      documentTitle,
      isOrganisation,
      isSelfSigner: false,
      isDirectTemplate: false,
      isReminder: false,
    }) ?? fallbackSubject;

  if (!isOrganisation) {
    return {
      subject,
      message: i18n._(msg`${inviterName} has invited you to ${actionVerb} the document "${documentTitle}".`),
    };
  }

  const message = includeSenderDetails
    ? i18n._(
        msg`${inviterName} on behalf of "${teamName}" has invited you to ${actionVerb} the document "${documentTitle}".`,
      )
    : i18n._(msg`${teamName} has invited you to ${actionVerb} the document "${documentTitle}".`);

  return { subject, message };
};
