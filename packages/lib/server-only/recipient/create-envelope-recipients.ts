import { DOCUMENT_AUDIT_LOG_TYPE } from '@documenso/lib/types/document-audit-logs';
import type { TRecipientAccessAuthTypes, TRecipientActionAuthTypes } from '@documenso/lib/types/document-auth';
import type { ApiRequestMetadata } from '@documenso/lib/universal/extract-request-metadata';
import { nanoid } from '@documenso/lib/universal/id';
import { createDocumentAuditLogData } from '@documenso/lib/utils/document-audit-logs';
import { createRecipientAuthOptions } from '@documenso/lib/utils/document-auth';
import { prisma } from '@documenso/prisma';
import { EnvelopeType, RecipientRole, SendStatus, SigningStatus } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import type { EnvelopeIdOptions } from '../../utils/envelope';
import { mapRecipientToLegacyRecipient } from '../../utils/recipients';
import { assertActionAuthAllowed } from '../auth/assert-action-auth-allowed';
import { assertEnvelopeMutable } from '../envelope/assert-envelope-mutable';
import { getEnvelopeWhereInput } from '../envelope/get-envelope-by-id';
import { assertCompatibleRecipientGrouping } from '../signature-level/assert-compatible-recipient-grouping';
import { assertCompatibleRecipientRole } from '../signature-level/assert-compatible-recipient-role';
import { assertAssistantRolesAllowedOnEnvelope } from './assert-assistant-signing-order';
import { assertNewRecipientEmailsAvailable } from './assert-new-recipient-emails';
import { assignOmittedRecipientSigningOrders } from './assign-omitted-recipient-signing-orders';
import { lockEnvelopeForRecipientAdd } from './lock-envelope-for-recipient-add';

export interface CreateEnvelopeRecipientsOptions {
  userId: number;
  teamId: number;
  id: EnvelopeIdOptions;
  recipients: {
    email: string;
    name: string;
    role: RecipientRole;
    signingOrder?: number | null;
    accessAuth?: TRecipientAccessAuthTypes[];
    actionAuth?: TRecipientActionAuthTypes[];
  }[];
  requestMetadata?: ApiRequestMetadata;
}

export const createEnvelopeRecipients = async ({
  userId,
  teamId,
  id,
  recipients: recipientsToCreate,
  requestMetadata,
}: CreateEnvelopeRecipientsOptions) => {
  const { envelopeWhereInput } = await getEnvelopeWhereInput({
    id,
    type: null,
    userId,
    teamId,
  });

  const envelope = await prisma.envelope.findFirst({
    where: envelopeWhereInput,
    include: {
      team: {
        select: {
          organisation: {
            select: {
              organisationClaim: true,
            },
          },
        },
      },
    },
  });

  if (!envelope) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Envelope not found',
    });
  }

  assertEnvelopeMutable(envelope);

  if (envelope.completedAt) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'Envelope already complete',
    });
  }

  // Solid Ten Sign (AUD-C12): an assistant needs sequential signing.
  await assertAssistantRolesAllowedOnEnvelope({
    envelopeId: envelope.id,
    roles: recipientsToCreate.map((recipient) => recipient.role),
  });

  for (const recipient of recipientsToCreate) {
    assertCompatibleRecipientRole({
      signatureLevel: envelope.signatureLevel,
      role: recipient.role,
    });
  }

  const createdRecipients = await prisma.$transaction(async (tx) => {
    // Lock the envelope so concurrent additions allocate distinct signing orders.
    // Solid Ten Sign (audit 2, A2-20): and refuse an add once the seal owns the envelope.
    await lockEnvelopeForRecipientAdd(tx, envelope.id);

    await assertEnvelopeMutable(envelope, tx);

    const existingRecipients = await tx.recipient.findMany({
      where: {
        envelopeId: envelope.id,
      },
    });

    assertCompatibleRecipientGrouping({
      signatureLevel: envelope.signatureLevel,
      recipients: recipientsToCreate,
      existingRecipients,
    });

    // Solid Ten Sign (RT2-L1): no new recipient with an email already on a sent document.
    assertNewRecipientEmailsAvailable({
      envelope,
      existingIds: existingRecipients.map((recipient) => recipient.id),
      resulting: [...existingRecipients, ...recipientsToCreate.map((recipient) => ({ email: recipient.email }))],
    });

    const normalizedRecipients = assignOmittedRecipientSigningOrders({
      recipients: recipientsToCreate.map((recipient) => ({
        ...recipient,
        email: recipient.email.toLowerCase(),
      })),
      existingRecipients,
    });

    return await Promise.all(
      normalizedRecipients.map(async (recipient) => {
        // Solid Ten Sign (O-F2): the one check for action auth (plan, and PASSWORD with password sign-in off).
        assertActionAuthAllowed({
          next: recipient.actionAuth,
          organisationClaim: envelope.team.organisation.organisationClaim,
        });

        const authOptions = createRecipientAuthOptions({
          accessAuth: recipient.accessAuth ?? [],
          actionAuth: recipient.actionAuth ?? [],
        });

        const createdRecipient = await tx.recipient.create({
          data: {
            envelopeId: envelope.id,
            name: recipient.name,
            email: recipient.email,
            role: recipient.role,
            signingOrder: recipient.signingOrder,
            token: nanoid(),
            sendStatus: recipient.role === RecipientRole.CC ? SendStatus.SENT : SendStatus.NOT_SENT,
            signingStatus: recipient.role === RecipientRole.CC ? SigningStatus.SIGNED : SigningStatus.NOT_SIGNED,
            authOptions,
          },
        });

        // Handle recipient created audit log.
        if (envelope.type === EnvelopeType.DOCUMENT) {
          await tx.documentAuditLog.create({
            data: createDocumentAuditLogData({
              type: DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_CREATED,
              envelopeId: envelope.id,
              metadata: requestMetadata,
              data: {
                recipientEmail: createdRecipient.email,
                recipientName: createdRecipient.name,
                recipientId: createdRecipient.id,
                recipientRole: createdRecipient.role,
                accessAuth: recipient.accessAuth ?? [],
                actionAuth: recipient.actionAuth ?? [],
              },
            }),
          });
        }

        return createdRecipient;
      }),
    );
  });

  return {
    recipients: createdRecipients.map((recipient) => mapRecipientToLegacyRecipient(recipient, envelope)),
  };
};
