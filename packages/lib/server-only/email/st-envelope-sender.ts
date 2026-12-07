import { prisma } from '@documenso/prisma';

import { isStReplyToSenderEnabled } from '../../constants/st-email-defaults';
import { resolveStReplyTo, toSafeHeaderEmail } from '../../utils/st-email-reply-to';
import { buildTeamWhereQuery } from '../../utils/teams';

export type StEnvelopeSender = {
  userId: number;
  name: string | null;
  email: string;
};

type FindStEnvelopeSenderOptions = { teamId: number } & (
  | { documentMetaId: string }
  | { envelopeId: string }
  | { userId: number }
);

/**
 * "The sender" of a document or template: the user who owns the envelope.
 *
 * Returns null when that user is disabled or is no longer a member of the envelope's team, so an
 * email of one team never carries the address of someone outside it. The envelope is looked up
 * inside the given team only.
 */
export const findStEnvelopeSender = async (options: FindStEnvelopeSenderOptions): Promise<StEnvelopeSender | null> => {
  const { teamId } = options;

  let ownerId: number;

  if ('userId' in options) {
    ownerId = options.userId;
  } else {
    const envelope = await prisma.envelope.findFirst({
      where:
        'documentMetaId' in options
          ? { documentMetaId: options.documentMetaId, teamId }
          : { id: options.envelopeId, teamId },
      select: { userId: true },
    });

    if (!envelope) {
      return null;
    }

    ownerId = envelope.userId;
  }

  const user = await prisma.user.findFirst({
    where: { id: ownerId, disabled: false },
    select: { id: true, name: true, email: true },
  });

  if (!user) {
    return null;
  }

  const team = await prisma.team.findFirst({
    where: buildTeamWhereQuery({ teamId, userId: user.id }),
    select: { id: true },
  });

  if (!team) {
    return null;
  }

  return { userId: user.id, name: user.name, email: user.email };
};

type ResolveStEmailReplyToOptions = {
  source: { type: 'team'; teamId: number } | { type: 'organisation'; organisationId: string };
  meta: { id?: string; emailReplyTo?: string | null } | null | undefined;
  /** Set when the envelope no longer exists (hard-deleted) and so cannot be looked up from its meta. */
  senderUserId?: number;
  isSenderReplyToAllowed: boolean;
  settingReplyTo: string | null | undefined;
};

export const resolveStEmailReplyTo = async ({
  source,
  meta,
  senderUserId,
  isSenderReplyToAllowed,
  settingReplyTo,
}: ResolveStEmailReplyToOptions): Promise<string | undefined> => {
  const isReplyToSenderEnabled = isStReplyToSenderEnabled();
  const documentReplyTo = meta?.emailReplyTo;

  let senderEmail: string | null = null;

  if (
    isReplyToSenderEnabled &&
    isSenderReplyToAllowed &&
    !toSafeHeaderEmail(documentReplyTo) &&
    source.type === 'team'
  ) {
    const sender = await findStEnvelopeSenderForEmail({ teamId: source.teamId, metaId: meta?.id, senderUserId });

    senderEmail = sender?.email ?? null;
  }

  return resolveStReplyTo({ isReplyToSenderEnabled, documentReplyTo, senderEmail, settingReplyTo });
};

const findStEnvelopeSenderForEmail = async ({
  teamId,
  metaId,
  senderUserId,
}: {
  teamId: number;
  metaId: string | undefined;
  senderUserId: number | undefined;
}) => {
  if (metaId) {
    return await findStEnvelopeSender({ teamId, documentMetaId: metaId });
  }

  if (senderUserId !== undefined) {
    return await findStEnvelopeSender({ teamId, userId: senderUserId });
  }

  return null;
};

/**
 * For a page that builds a new document's meta in the browser from the team settings (embed
 * authoring): with the switch on the setting must not be copied in as if it were typed.
 */
export const withoutStCopiedReplyTo = <T extends { emailReplyTo: string | null }>(settings: T): T =>
  isStReplyToSenderEnabled() ? { ...settings, emailReplyTo: null } : settings;

type GetStSenderTemplateVariablesOptions = {
  teamId: number;
  envelopeId: string;
  teamName: string;
  /** Used for {sender.email} when the owner may not be used (left the team, disabled). */
  replyToEmail: string | undefined;
};

/**
 * The {sender.*} and {team.name} placeholder values. The sender is the envelope owner, as for the
 * Reply-To; when the owner may not be used, the team stands in for them.
 */
export const getStSenderTemplateVariables = async ({
  teamId,
  envelopeId,
  teamName,
  replyToEmail,
}: GetStSenderTemplateVariablesOptions) => {
  const sender = await findStEnvelopeSender({ teamId, envelopeId });

  return {
    'sender.name': sender ? sender.name || sender.email : teamName,
    'sender.email': sender?.email ?? replyToEmail ?? '',
    'team.name': teamName,
  };
};
