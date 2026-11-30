import { plainRefusal } from '@documenso/lib/errors/plain-refusal';
import { DOCUMENT_AUDIT_LOG_TYPE } from '@documenso/lib/types/document-audit-logs';
import type { TRecipientAccessAuthTypes } from '@documenso/lib/types/document-auth';
import { type TRecipientActionAuthTypes, ZRecipientAuthOptionsSchema } from '@documenso/lib/types/document-auth';
import type { ApiRequestMetadata } from '@documenso/lib/universal/extract-request-metadata';
import { createDocumentAuditLogData, diffRecipientChanges } from '@documenso/lib/utils/document-audit-logs';
import { createRecipientAuthOptions } from '@documenso/lib/utils/document-auth';
import { prisma } from '@documenso/prisma';
import { EnvelopeType, RecipientRole, SendStatus, SigningStatus } from '@prisma/client';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { extractLegacyIds } from '../../universal/id';
import type { EnvelopeIdOptions } from '../../utils/envelope';
import { mapFieldToLegacyField } from '../../utils/fields';
import { canRecipientBeModified } from '../../utils/recipients';
import { assertActionAuthAllowed } from '../auth/assert-action-auth-allowed';
import { assertEnvelopeMutable } from '../envelope/assert-envelope-mutable';
import { lockEnvelopeForRecipientChange } from '../envelope/envelope-transition-lock';
import { getEnvelopeWhereInput } from '../envelope/get-envelope-by-id';
import { prepareRecipientEmailChanges } from '../recipient-reassign/recipient-email-change';
import { assertCompatibleRecipientGrouping } from '../signature-level/assert-compatible-recipient-grouping';
import { assertCompatibleRecipientRole } from '../signature-level/assert-compatible-recipient-role';
import { assertAssistantRolesAllowedOnEnvelope } from './assert-assistant-signing-order';
import { assertRecipientChangeAllowed, keepsRecipientStatus } from './assert-recipient-change-allowed';
import { isSealDueAfterRecipientChange, queueSealAfterRecipientChange } from './seal-after-recipient-change';

export interface UpdateEnvelopeRecipientsOptions {
  userId: number;
  teamId: number;
  id: EnvelopeIdOptions;
  recipients: {
    id: number;
    email?: string;
    name?: string;
    role?: RecipientRole;
    signingOrder?: number | null;
    accessAuth?: TRecipientAccessAuthTypes[];
    actionAuth?: TRecipientActionAuthTypes[];
  }[];
  requestMetadata: ApiRequestMetadata;
}

export const updateEnvelopeRecipients = async ({
  userId,
  teamId,
  id,
  recipients,
  requestMetadata,
}: UpdateEnvelopeRecipientsOptions) => {
  const { envelopeWhereInput } = await getEnvelopeWhereInput({
    id,
    type: null,
    userId,
    teamId,
  });

  const envelope = await prisma.envelope.findFirst({
    where: envelopeWhereInput,
    include: {
      fields: true,
      recipients: true,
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
    roles: recipients.map((recipient) => recipient.role),
  });

  for (const recipient of recipients) {
    if (recipient.role === undefined) {
      continue;
    }

    assertCompatibleRecipientRole({
      signatureLevel: envelope.signatureLevel,
      role: recipient.role,
    });
  }

  const orderUpdates = recipients.flatMap((update) => {
    const existingRecipient = envelope.recipients.find((recipient) => recipient.id === update.id);

    if (!existingRecipient || update.signingOrder === undefined) {
      return [];
    }

    return [{ ...existingRecipient, ...update }];
  });

  const orderUpdateIds = new Set(orderUpdates.map((recipient) => recipient.id));

  assertCompatibleRecipientGrouping({
    signatureLevel: envelope.signatureLevel,
    recipients: orderUpdates,
    existingRecipients: envelope.recipients.filter((recipient) => !orderUpdateIds.has(recipient.id)),
  });

  const recipientsToUpdate = recipients.map((recipient) => {
    const originalRecipient = envelope.recipients.find((existingRecipient) => existingRecipient.id === recipient.id);

    // Solid Ten Sign (R-1): the one recipient-change check (email and role of a completed recipient).
    if (originalRecipient) {
      assertRecipientChangeAllowed(originalRecipient, { email: recipient.email, role: recipient.role });
    }

    if (!originalRecipient) {
      throw plainRefusal(
        AppErrorCode.NOT_FOUND,
        'This recipient is not on this document. Reload the page and try again.',
        { recipientId: recipient.id },
      );
    }

    if (!canRecipientBeModified(originalRecipient, envelope.fields)) {
      throw new AppError(AppErrorCode.INVALID_REQUEST, {
        message: 'Cannot modify a recipient who has already interacted with the document',
      });
    }

    return {
      originalRecipient,
      updateData: recipient,
    };
  });

  const emailChanges = await prepareRecipientEmailChanges({
    envelope,
    changes: recipientsToUpdate.map(({ originalRecipient, updateData }) => ({
      previous: originalRecipient,
      newEmail: updateData.email ?? originalRecipient.email,
    })),
    resultingRecipients: envelope.recipients.map((existing) => ({
      id: existing.id,
      email: recipients.find((update) => update.id === existing.id)?.email ?? existing.email,
    })),
  });

  const { updatedRecipients, isSealDue } = await prisma.$transaction(async (tx) => {
    await assertEnvelopeMutable(envelope, tx);

    // Solid Ten Sign (FS2-C1): lock, and refuse when a recipient being edited signed, declined
    // or got a new link since it was read.
    await lockEnvelopeForRecipientChange(
      tx,
      envelope.id,
      recipientsToUpdate.map(({ originalRecipient }) => originalRecipient),
    );

    const updated = await Promise.all(
      recipientsToUpdate.map(async ({ originalRecipient, updateData }) => {
        let authOptions = ZRecipientAuthOptionsSchema.parse(originalRecipient.authOptions);

        if (updateData.actionAuth !== undefined || updateData.accessAuth !== undefined) {
          // Solid Ten Sign (O-F2): the one check for action auth; what is stored may stay.
          assertActionAuthAllowed({
            next: updateData.actionAuth,
            previous: authOptions.actionAuth,
            organisationClaim: envelope.team.organisation.organisationClaim,
          });

          authOptions = createRecipientAuthOptions({
            accessAuth: updateData.accessAuth || authOptions.accessAuth,
            actionAuth: updateData.actionAuth || authOptions.actionAuth,
          });
        }

        const mergedRecipient = {
          ...originalRecipient,
          ...updateData,
        };

        const updatedRecipient = await tx.recipient.update({
          where: {
            id: originalRecipient.id,
            envelopeId: envelope.id,
          },
          data: {
            name: mergedRecipient.name,
            email: mergedRecipient.email.toLowerCase(),
            role: mergedRecipient.role,
            signingOrder: mergedRecipient.signingOrder,
            envelopeId: envelope.id,
            // Solid Ten Sign (Q-4, R-3): keep the send and signing status unless the email changes or
            // the role moves to or from CC (keepsRecipientStatus).
            ...(keepsRecipientStatus(originalRecipient, mergedRecipient)
              ? {}
              : {
                  sendStatus: mergedRecipient.role === RecipientRole.CC ? SendStatus.SENT : SendStatus.NOT_SENT,
                  signingStatus:
                    mergedRecipient.role === RecipientRole.CC ? SigningStatus.SIGNED : SigningStatus.NOT_SIGNED,
                }),
            authOptions,
            ...emailChanges.resetDataFor(originalRecipient.id),
          },
          include: {
            fields: true,
          },
        });

        await emailChanges.recordAudit(tx, updatedRecipient, requestMetadata);

        // Clear all fields if the recipient role is changed to a type that cannot have fields.
        if (
          originalRecipient.role !== updatedRecipient.role &&
          (updatedRecipient.role === RecipientRole.CC || updatedRecipient.role === RecipientRole.VIEWER)
        ) {
          await tx.field.deleteMany({
            where: {
              recipientId: updatedRecipient.id,
            },
          });
        }

        // Handle recipient updated audit log.
        if (envelope.type === EnvelopeType.DOCUMENT) {
          const changes = diffRecipientChanges(originalRecipient, updatedRecipient);

          if (changes.length > 0) {
            await tx.documentAuditLog.create({
              data: createDocumentAuditLogData({
                type: DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_UPDATED,
                envelopeId: envelope.id,
                metadata: requestMetadata,
                data: {
                  recipientEmail: updatedRecipient.email,
                  recipientName: updatedRecipient.name,
                  recipientId: updatedRecipient.id,
                  recipientRole: updatedRecipient.role,
                  changes,
                },
              }),
            });
          }
        }

        return updatedRecipient;
      }),
    );

    // Solid Ten Sign (audit 2, A2-34): turning the last pending signer into a CC leaves the rest
    // signed.
    return { updatedRecipients: updated, isSealDue: await isSealDueAfterRecipientChange(tx, envelope) };
  });

  await emailChanges.notify(requestMetadata);

  if (isSealDue) {
    await queueSealAfterRecipientChange({ envelope, requestMetadata: requestMetadata.requestMetadata });
  }

  return {
    recipients: updatedRecipients.map((recipient) => ({
      ...recipient,
      ...extractLegacyIds(envelope),
      fields: recipient.fields.map((field) => mapFieldToLegacyField(field, envelope)),
    })),
  };
};
