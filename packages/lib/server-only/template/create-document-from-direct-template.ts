import { plainRefusal } from '@documenso/lib/errors/plain-refusal';
import { nanoid, prefixedId } from '@documenso/lib/universal/id';
import { prisma } from '@documenso/prisma';
import type { TSignFieldWithTokenMutationSchema } from '@documenso/trpc/server/field-router/schema';
import type { Field, Signature } from '@prisma/client';
import {
  DocumentSigningOrder,
  DocumentSource,
  DocumentStatus,
  EnvelopeType,
  FieldType,
  Prisma,
  RecipientRole,
  SendStatus,
  SigningStatus,
  WebhookTriggerEvents,
} from '@prisma/client';
import pMap from 'p-map';
import { match } from 'ts-pattern';
import { z } from 'zod';
import { checkFieldValue, representationForVersion } from '../../advanced-fields-validation/field-value-rules';
import { getReadOnlyIdentityValue } from '../../advanced-fields-validation/read-only-identity-value';
import { formatDateFieldStamp } from '../../constants/date-formats';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { jobs } from '../../jobs/client';
import { DOCUMENT_AUDIT_LOG_TYPE, RECIPIENT_DIFF_TYPE } from '../../types/document-audit-logs';
import type { TRecipientActionAuthTypes } from '../../types/document-auth';
import { DocumentAccessAuth, ZRecipientAuthOptionsSchema } from '../../types/document-auth';
import { extractDerivedDocumentEmailSettings } from '../../types/document-email';
import { ZFieldMetaSchema } from '../../types/field-meta';
import { ZSignatureLevelSchema } from '../../types/signature-level';
import { mapEnvelopeToWebhookDocumentPayload, ZWebhookDocumentSchema } from '../../types/webhook-payload';
import type { ApiRequestMetadata } from '../../universal/extract-request-metadata';
import { getFileServerSide } from '../../universal/upload/get-file.server';
import { putPdfFileServerSide } from '../../universal/upload/put-file.server';
import { isRequiredField } from '../../utils/advanced-fields-helpers';
import { describeFieldForUserAtStart } from '../../utils/describe-field';
import { extractDerivedDocumentMeta, resolveDirectTemplateStampMeta } from '../../utils/document';
import type { CreateDocumentAuditLogDataResponse } from '../../utils/document-audit-logs';
import { createDocumentAuditLogData } from '../../utils/document-audit-logs';
import {
  createDocumentAuthOptions,
  createRecipientAuthOptions,
  extractDocumentAuthMethods,
} from '../../utils/document-auth';
import { mapSecondaryIdToTemplateId } from '../../utils/envelope';
import {
  assertEnvelopeContentLimits,
  buildEnvelopeContentCopyData,
  getContentsMissingImages,
} from '../../utils/envelope-content';
import { isCalculatedField } from '../../utils/field-conditions';
import { getRecipientsInActiveSigningStep } from '../../utils/recipient-groups';
import {
  getRecipientsWithMissingFields,
  isRecipientBefore,
  sortRecipientsBySigningPosition,
} from '../../utils/recipients';
import { sanitizeSingleLineText } from '../../utils/safe-text';
import { isSignatureImageValue, splitSignatureValue } from '../../utils/split-signature-value';
import { assertTemplateActionAuthCopyAllowed } from '../auth/assert-action-auth-allowed';
import { loadContentImages } from '../data-content/load-content-images';
import { sendDocument } from '../document/send-document';
import { validateFieldAuth } from '../document/validate-field-auth';
import { incrementDocumentId } from '../envelope/increment-id';
import {
  RENDER_CONTENTS_CONCURRENCY,
  renderContentsOntoPdf,
} from '../envelope-content/insert-contents-into-envelope-item';
import { assertNoFileFieldsForDirectTemplate } from '../field-file/assert-file-fields';
import { applyFieldLogic } from '../field-logic/apply-field-logic';
import { assertFieldLogicReadyToSend } from '../field-logic/assert-field-logic';
import { assertSignatureImageDecodes } from '../pdf/assert-signature-image';
import { applyDirectTemplateSubmissionRules, type DirectTemplateHooks } from '../public-form/direct-template-hooks';
import { assertOrganisationRatesAndLimits } from '../rate-limit/assert-organisation-rates-and-limits';
import { assignOmittedRecipientSigningOrders } from '../recipient/assign-omitted-recipient-signing-orders';
import { resolveSignatureLevel } from '../signature-level/resolve-signature-level';
import { getTeamSettings } from '../team/get-team-settings';
import { assertSenderNotDisabled } from '../user/assert-user-not-disabled';
import { triggerWebhook } from '../webhooks/trigger/trigger-webhook';

export type CreateDocumentFromDirectTemplateOptions = {
  directRecipientName?: string;
  directRecipientEmail: string;
  directTemplateToken: string;
  directTemplateExternalId?: string;
  signedFieldValues: TSignFieldWithTokenMutationSchema[];
  templateUpdatedAt: Date;
  requestMetadata: ApiRequestMetadata;
  user?: {
    id: number;
    name?: string;
    email: string;
  };
  nextSigner?: {
    email: string;
    name: string;
  };
  /**
   * Solid Ten public form hooks; see `direct-template-hooks.ts`.
   */
  hooks?: DirectTemplateHooks;
};

type CreatedDirectRecipientField = {
  field: Field & { signature?: Signature | null };
  derivedRecipientActionAuth?: TRecipientActionAuthTypes;
};

export const ZCreateDocumentFromDirectTemplateResponseSchema = z.object({
  token: z.string(),
  envelopeId: z.string(),
  documentId: z.number(),
  recipientId: z.number(),
});

export type TCreateDocumentFromDirectTemplateResponse = z.infer<typeof ZCreateDocumentFromDirectTemplateResponseSchema>;

/** Solid Ten Sign (N-1): what a visitor sees when the template behind a direct link is not set up right. */
export const BROKEN_DIRECT_LINK_MESSAGE = 'This form is not set up correctly. Contact the sender.';

const refuseBrokenDirectLink = async (
  templateEnvelopeId: string,
  problem: string,
  code: string = AppErrorCode.MISSING_SIGNATURE_FIELD,
) => {
  await prisma.documentAuditLog
    .create({
      data: createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.DIRECT_LINK_SUBMISSION_REFUSED,
        envelopeId: templateEnvelopeId,
        data: { problem },
      }),
    })
    .catch((err) => console.error('[direct-link] could not record the refused submission', err));

  return plainRefusal(code, BROKEN_DIRECT_LINK_MESSAGE, { templateEnvelopeId, problem });
};

export const createDocumentFromDirectTemplate = async ({
  directRecipientName: initialDirectRecipientName,
  directRecipientEmail: providedDirectRecipientEmail,
  directTemplateToken,
  directTemplateExternalId,
  signedFieldValues: submittedFieldValues,
  templateUpdatedAt,
  nextSigner: providedNextSigner,
  requestMetadata,
  user,
  hooks,
}: CreateDocumentFromDirectTemplateOptions): Promise<TCreateDocumentFromDirectTemplateResponse> => {
  const directRecipientEmail = providedDirectRecipientEmail.toLowerCase();

  // Solid Ten Sign (AUD-C5): every stranger-supplied name is one clean line (S-L5), here too.
  const nextSigner = providedNextSigner
    ? { ...providedNextSigner, name: sanitizeSingleLineText(providedNextSigner.name).slice(0, 255) }
    : undefined;

  if (nextSigner && !nextSigner.name) {
    throw new AppError(AppErrorCode.INVALID_BODY, { message: 'The next signer needs a name.' });
  }

  const directTemplateEnvelope = await prisma.envelope.findFirst({
    where: {
      directLink: {
        token: directTemplateToken,
      },
    },
    include: {
      recipients: {
        include: {
          fields: true,
        },
      },
      directLink: true,
      envelopeItems: {
        include: {
          documentData: true,
        },
      },
      contents: true,
      documentMeta: true,
      user: {
        select: {
          id: true,
          email: true,
          name: true,
        },
      },
      team: {
        select: {
          organisationId: true,
          organisation: {
            select: {
              organisationClaim: {
                select: {
                  recipientCount: true,
                  envelopeContentCount: true,
                  envelopeContentImageCount: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!directTemplateEnvelope?.directLink?.enabled) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, { message: 'Invalid or missing template' });
  }

  await assertSenderNotDisabled({ userId: directTemplateEnvelope.userId });

  if (
    nextSigner &&
    (!directTemplateEnvelope.documentMeta?.allowDictateNextSigner ||
      directTemplateEnvelope.documentMeta?.signingOrder !== DocumentSigningOrder.SEQUENTIAL)
  ) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'You need to enable allowDictateNextSigner and sequential signing to dictate the next signer',
    });
  }

  const directTemplateEnvelopeLegacyId = mapSecondaryIdToTemplateId(directTemplateEnvelope.secondaryId);

  if (directTemplateEnvelope.envelopeItems.length < 1) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'Invalid number of envelope items',
    });
  }

  const settings = await getTeamSettings({
    userId: directTemplateEnvelope.userId,
    teamId: directTemplateEnvelope.teamId,
  });

  const { recipients, directLink } = directTemplateEnvelope;

  const directTemplateRecipient = recipients.find((recipient) => recipient.id === directLink.directTemplateRecipientId);

  if (!directTemplateRecipient || directTemplateRecipient.role === RecipientRole.CC) {
    throw await refuseBrokenDirectLink(
      directTemplateEnvelope.id,
      'The direct link signer is missing or is a CC recipient.',
      AppErrorCode.INVALID_REQUEST,
    );
  }

  // Solid Ten: a submission arrives in one request with no signing token, so it cannot
  // carry attached files.
  assertNoFileFieldsForDirectTemplate(recipients.flatMap((recipient) => recipient.fields));

  // Solid Ten Sign (N-1): a set-up fault of the template is not the visitor's to fix. The visitor
  // gets a plain message; the template's owner gets an entry on the template page.
  try {
    assertFieldLogicReadyToSend({
      envelope: directTemplateEnvelope,
      fields: recipients.flatMap((recipient) => recipient.fields),
      recipients,
    });
  } catch (err) {
    if (err instanceof AppError && err.code === AppErrorCode.MISSING_SIGNATURE_FIELD) {
      throw await refuseBrokenDirectLink(directTemplateEnvelope.id, err.message);
    }

    throw err;
  }

  // Solid Ten Sign (O-F2): the one action-auth check for what the new document copies. A
  // "Require password" the server cannot honour is the template's fault, not the visitor's.
  try {
    assertTemplateActionAuthCopyAllowed(directTemplateEnvelope);
  } catch (err) {
    if (err instanceof AppError && err.code === AppErrorCode.INVALID_BODY) {
      throw await refuseBrokenDirectLink(directTemplateEnvelope.id, err.message, AppErrorCode.INVALID_BODY);
    }

    throw err;
  }

  const { signedFieldValues, notRequiredFieldIds } = applyDirectTemplateSubmissionRules({
    directTemplateRecipient,
    signedFieldValues: submittedFieldValues,
  });

  const recipientsWithMissingFields = getRecipientsWithMissingFields(
    recipients,
    recipients.flatMap((recipient) => recipient.fields),
  );

  if (recipientsWithMissingFields.length > 0) {
    throw await refuseBrokenDirectLink(
      directTemplateEnvelope.id,
      'One or more signers on this template have no signature field.',
    );
  }

  // Mirrors the checks in `sendDocument`, which this flow never reaches since
  // it creates the document directly in PENDING.
  if (getContentsMissingImages(directTemplateEnvelope.contents).length > 0) {
    throw await refuseBrokenDirectLink(
      directTemplateEnvelope.id,
      'An image block on this template has no image.',
      'MISSING_CONTENT_IMAGE',
    );
  }

  assertEnvelopeContentLimits(
    directTemplateEnvelope.contents.map((content) => content.contentMeta.type),
    directTemplateEnvelope.team.organisation.organisationClaim,
  );

  if (directTemplateEnvelope.updatedAt.getTime() !== templateUpdatedAt.getTime()) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, { message: 'Template no longer matches' });
  }

  const { derivedRecipientAccessAuth, documentAuthOption: templateAuthOptions } = extractDocumentAuthMethods({
    documentAuth: directTemplateEnvelope.authOptions,
  });

  let directRecipientName = user?.name || initialDirectRecipientName;

  // Ensure typesafety when we add more options.
  const isAccessAuthValid = match(derivedRecipientAccessAuth.at(0))
    .with(DocumentAccessAuth.ACCOUNT, () => user && user?.email === directRecipientEmail)
    .with(DocumentAccessAuth.TWO_FACTOR_AUTH, () => false) // Not supported for direct templates
    .with(undefined, () => true)
    .exhaustive();

  if (!isAccessAuthValid) {
    throw new AppError(AppErrorCode.UNAUTHORIZED, { message: 'You must be logged in' });
  }

  // Solid Ten Sign (AUD-C4): a stranger never chooses who gets an email (S-H3), on every direct
  // link, not only on public forms. The email counts as verified when a public form verified it,
  // or when the signed-in account has that email. Otherwise no mail goes to that address (its
  // recipient row gets `unverifiedEmailAt`, see `recipient-mail.ts`) and the next signer cannot be
  // dictated. The recipients the owner set in the template and the owner notices are unchanged.
  const isDirectRecipientEmailVerified = hooks
    ? !hooks.disableRecipientEmails
    : Boolean(user && user.email.toLowerCase() === directRecipientEmail.toLowerCase());

  if (nextSigner && !isDirectRecipientEmailVerified) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'Sign in with this email address before you choose the next signer.',
      userMessage: 'Sign in with this email address before you choose the next signer.',
    });
  }

  const directTemplateRecipientAuthOptions = ZRecipientAuthOptionsSchema.parse(directTemplateRecipient.authOptions);

  const nonDirectTemplateRecipients = directTemplateEnvelope.recipients.filter(
    (recipient) => recipient.id !== directTemplateRecipient.id,
  );

  // Number unordered recipients by template position since the copies get new ids.
  const signingOrderByTemplateRecipientId = new Map(
    assignOmittedRecipientSigningOrders({
      recipients: sortRecipientsBySigningPosition(recipients),
    }).map((recipient) => [recipient.id, recipient.signingOrder]),
  );

  const resolveSigningOrder = (templateRecipientId: number) =>
    signingOrderByTemplateRecipientId.get(templateRecipientId) ?? null;

  // Carry the template's level forward, coercing if the instance mode has
  // changed since the template was created. ZSignatureLevelSchema parses the
  // free-form TEXT column defensively. Resolved before meta extraction so
  // signingOrder picks up the TSP-appropriate default + assertion.
  const signatureLevel = resolveSignatureLevel({
    requested: ZSignatureLevelSchema.parse(directTemplateEnvelope.signatureLevel),
    strict: false,
  });

  // Solid Ten Sign: the zone and date format come from `resolveDirectTemplateStampMeta`, the same
  // helper that gives the direct-link pages their date preview and tooltip. The template zone is
  // repaired (an older zone that is not valid becomes Etc/UTC; a valid one gets its canonical
  // spelling); a template zone that is not set falls through to the team/organisation default.
  const derivedDocumentMeta = extractDerivedDocumentMeta(
    settings,
    {
      ...directTemplateEnvelope.documentMeta,
      ...resolveDirectTemplateStampMeta(directTemplateEnvelope.documentMeta, settings),
    },
    signatureLevel,
  );

  // The resulting document contains every non-direct template recipient plus the
  // direct recipient that is signing now. A recipientCount of 0 means unlimited.
  // This mirrors the check in `sendDocument`, but must be done here because this
  // flow creates the document directly in PENDING and swallows `sendDocument` errors.
  const maximumRecipientCount = directTemplateEnvelope.team.organisation.organisationClaim.recipientCount;
  const resultingRecipientCount = nonDirectTemplateRecipients.length + 1;

  if (maximumRecipientCount > 0 && resultingRecipientCount > maximumRecipientCount) {
    throw new AppError('RECIPIENT_LIMIT_EXCEEDED', {
      message: `You cannot send a document with more than ${maximumRecipientCount} recipients`,
      statusCode: 400,
    });
  }

  // Solid Ten Sign (L round 2, L1-F): a value for a field this link does not have (another
  // template's field, an id that does not exist) refuses the whole submission; before, it was
  // silently ignored.
  const knownFieldIds = new Set(directTemplateRecipient.fields.map((templateField) => templateField.id));

  // The version-1 page sends { fieldId: 0 } for a field it has no value for: not a field.
  const isUnknownField = (fieldId: number) => fieldId !== 0 && !knownFieldIds.has(fieldId);

  if (signedFieldValues.some((signedFieldValue) => isUnknownField(signedFieldValue.fieldId))) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: 'A submitted field is not part of this form.',
      userMessage: 'A submitted field is not part of this form.',
    });
  }

  // Associate, validate and map to a query every direct template recipient field with the provided fields.
  // Only process fields that are either required or have been signed by the user
  const fieldsToProcess = directTemplateRecipient.fields.filter((templateField) => {
    const signedFieldValue = signedFieldValues.find((value) => value.fieldId === templateField.id);

    // Custom logic for V2 to include all fields, since v1 excludes read only
    // and prefilled fields.
    if (directTemplateEnvelope.internalVersion === 2) {
      return true;
    }

    // Include if it's required or has a signed value
    return isRequiredField(templateField) || signedFieldValue !== undefined;
  });

  const createDirectRecipientFieldArgs = await Promise.all(
    fieldsToProcess.map(async (templateField) => {
      const signedFieldValue = signedFieldValues.find((value) => value.fieldId === templateField.id);

      if (isRequiredField(templateField) && !signedFieldValue && !notRequiredFieldIds.has(templateField.id)) {
        throw new AppError(AppErrorCode.INVALID_BODY, {
          message: 'Invalid, missing or changed fields',
        });
      }

      if (templateField.type === FieldType.NAME && directRecipientName === undefined) {
        // Solid Ten Sign (AUD-C5): the same single-line cleaning as the typed name.
        directRecipientName =
          signedFieldValue?.value === undefined
            ? undefined
            : sanitizeSingleLineText(signedFieldValue.value).slice(0, 255);
      }

      const derivedRecipientActionAuth = await validateFieldAuth({
        documentAuthOptions: directTemplateEnvelope.authOptions,
        recipient: {
          authOptions: directTemplateRecipient.authOptions,
          email: directRecipientEmail,
          envelopeId: directTemplateEnvelope.id,
        },
        field: templateField,
        userId: user?.id,
        authOptions: signedFieldValue?.authOptions,
      });

      if (!signedFieldValue) {
        return {
          templateField,
          customText: '',
          derivedRecipientActionAuth,
          signature: null,
        };
      }

      const { isBase64 } = signedFieldValue;

      // Solid Ten Sign (audit 2, A2-27 review): a read-only EMAIL/NAME/INITIALS field stores the
      // direct-link signer's own name or email, whatever value was sent for the field.
      const directSigner = { name: directRecipientName ?? '', email: directRecipientEmail };
      const value = getReadOnlyIdentityValue(templateField, directSigner) ?? signedFieldValue.value;

      // Solid Ten Sign (audit 2, A2-43 review): one answer for the value check and for storage.
      const isImage = isSignatureImageValue(isBase64, value ?? '');

      // Solid Ten Sign (L round 2): the one set of value rules every signing route uses
      // (field-value-rules.ts), in the representation this template stores. Nothing filled in is
      // allowed for an optional field (the V2 page sends "" for an untouched one), refused for a
      // required one; a field hidden by field logic is not required.
      const valueCheck = checkFieldValue({
        field: templateField,
        value,
        representation: representationForVersion(directTemplateEnvelope.internalVersion),
        isRequired: isRequiredField(templateField) && !notRequiredFieldIds.has(templateField.id),
        isBase64: isImage,
        typedSignatureEnabled: derivedDocumentMeta.typedSignatureEnabled,
        // Solid Ten Sign (audit 2, A2-27): the direct-link signer, for read-only EMAIL/NAME/INITIALS.
        recipient: directSigner,
      });

      if (valueCheck.result === 'refused') {
        // The reason names the field (O-F4).
        throw new AppError(AppErrorCode.INVALID_BODY, { message: valueCheck.reason, userMessage: valueCheck.reason });
      }

      const isSignatureField =
        templateField.type === FieldType.SIGNATURE || templateField.type === FieldType.FREE_SIGNATURE;

      let customText = !isSignatureField ? value : '';

      const { signatureImageAsBase64, typedSignature } = splitSignatureValue({
        isSignatureField,
        isImage,
        value: value ?? '',
        fieldName: describeFieldForUserAtStart(templateField),
      });

      // Solid Ten Sign (audit 2, A2-2/A2-41): decode the image once, as the seal will.
      if (signatureImageAsBase64) {
        await assertSignatureImageDecodes(signatureImageAsBase64, describeFieldForUserAtStart(templateField));
      }

      if (templateField.type === FieldType.DATE) {
        customText = formatDateFieldStamp({
          timezone: derivedDocumentMeta.timezone,
          dateFormat: derivedDocumentMeta.dateFormat,
        });
      }

      if (isSignatureField && !signatureImageAsBase64 && !typedSignature) {
        throw new AppError(AppErrorCode.INVALID_BODY, {
          message: 'Signature field must have a signature',
          userMessage: 'Signature field must have a signature',
        });
      }

      return {
        templateField,
        customText,
        derivedRecipientActionAuth,
        signature: isSignatureField
          ? {
              signatureImageAsBase64,
              typedSignature,
            }
          : null,
      };
    }),
  );

  const directTemplateNonSignatureFields = createDirectRecipientFieldArgs.filter(({ signature }) => signature === null);

  const directTemplateSignatureFields = createDirectRecipientFieldArgs.filter(({ signature }) => signature !== null);

  // Enforce the organisation document-creation limit before creating the document.
  await assertOrganisationRatesAndLimits({
    organisationId: directTemplateEnvelope.team.organisationId,
    type: 'document',
    count: 1,
  });

  const initialRequestTime = new Date();

  // Key = original envelope item ID
  // Value = duplicated envelope item ID.
  const oldEnvelopeItemToNewEnvelopeItemIdMap: Record<string, string> = {};

  // The document is created directly in PENDING, so `sendDocument` below will
  // not insert the contents (it only does so from DRAFT).
  const contentImages = await loadContentImages(directTemplateEnvelope.contents);

  const envelopeItemsToCreate = await pMap(
    directTemplateEnvelope.envelopeItems,
    async (item, i) => {
      const buffer = await getFileServerSide(item.documentData);

      const titleToUse = item.title || directTemplateEnvelope.title;

      const itemContents = directTemplateEnvelope.contents.filter((content) => content.envelopeItemId === item.id);

      const envelopeItemWithContents = await renderContentsOntoPdf({
        pdfData: buffer,
        contents: itemContents,
        images: contentImages,
      });

      const { documentData: newDocumentData } = await putPdfFileServerSide(
        {
          name: titleToUse,
          type: 'application/pdf',
          arrayBuffer: async () => Promise.resolve(envelopeItemWithContents),
        },
        // Kept as the initial data so the original PDF survives the rendered contents.
        item.documentData.data,
      );

      const newEnvelopeItemId = prefixedId('envelope_item');

      oldEnvelopeItemToNewEnvelopeItemIdMap[item.id] = newEnvelopeItemId;

      return {
        id: newEnvelopeItemId,
        title: titleToUse.endsWith('.pdf') ? titleToUse.slice(0, -4) : titleToUse,
        documentDataId: newDocumentData.id,
        order: item.order !== undefined ? item.order : i + 1,
      };
    },
    { concurrency: RENDER_CONTENTS_CONCURRENCY },
  );

  const documentMeta = await prisma.documentMeta.create({
    data: derivedDocumentMeta,
  });

  const incrementedDocumentId = await incrementDocumentId();

  const envelopeId = prefixedId('envelope');

  const contentsToCreate = buildEnvelopeContentCopyData({
    contents: directTemplateEnvelope.contents,
    envelopeId,
    envelopeItemIdMap: oldEnvelopeItemToNewEnvelopeItemIdMap,
  });

  const { createdEnvelope, recipientId, token } = await prisma.$transaction(async (tx) => {
    // Create the envelope and non direct template recipients.
    const createdEnvelope = await tx.envelope.create({
      data: {
        id: envelopeId,
        secondaryId: incrementedDocumentId.formattedDocumentId,
        type: EnvelopeType.DOCUMENT,
        internalVersion: directTemplateEnvelope.internalVersion,
        signatureLevel,
        qrToken: prefixedId('qr'),
        source: DocumentSource.TEMPLATE_DIRECT_LINK,
        templateId: directTemplateEnvelopeLegacyId,
        userId: directTemplateEnvelope.userId,
        teamId: directTemplateEnvelope.teamId,
        title: directTemplateEnvelope.title,
        createdAt: initialRequestTime,
        status: DocumentStatus.PENDING,
        externalId: directTemplateExternalId,
        visibility: settings.documentVisibility,
        envelopeItems: {
          createMany: {
            data: envelopeItemsToCreate,
          },
        },
        authOptions: createDocumentAuthOptions({
          globalAccessAuth: templateAuthOptions.globalAccessAuth,
          globalActionAuth: templateAuthOptions.globalActionAuth,
        }),
        recipients: {
          createMany: {
            data: nonDirectTemplateRecipients.map((recipient) => {
              const authOptions = ZRecipientAuthOptionsSchema.parse(recipient?.authOptions);

              return {
                email: recipient.email,
                name: recipient.name,
                role: recipient.role,
                authOptions: createRecipientAuthOptions({
                  accessAuth: authOptions.accessAuth,
                  actionAuth: authOptions.actionAuth,
                }),
                sendStatus: recipient.role === RecipientRole.CC ? SendStatus.SENT : SendStatus.NOT_SENT,
                signingStatus: recipient.role === RecipientRole.CC ? SigningStatus.SIGNED : SigningStatus.NOT_SIGNED,
                signingOrder: resolveSigningOrder(recipient.id),
                token: nanoid(),
              };
            }),
          },
        },
        documentMetaId: documentMeta.id,
      },
      include: {
        recipients: true,
        team: {
          select: {
            url: true,
          },
        },
      },
    });

    if (contentsToCreate.length > 0) {
      await tx.envelopeContent.createMany({
        data: contentsToCreate,
      });
    }

    let nonDirectRecipientFieldsToCreate: Omit<Field, 'id' | 'secondaryId' | 'templateId'>[] = [];

    Object.values(nonDirectTemplateRecipients).forEach((templateRecipient) => {
      const recipient = createdEnvelope.recipients.find((recipient) => recipient.email === templateRecipient.email);

      if (!recipient) {
        throw new Error('Recipient not found.');
      }

      nonDirectRecipientFieldsToCreate = nonDirectRecipientFieldsToCreate.concat(
        templateRecipient.fields.map((field) => ({
          envelopeId: createdEnvelope.id,
          envelopeItemId: oldEnvelopeItemToNewEnvelopeItemIdMap[field.envelopeItemId],
          recipientId: recipient.id,
          type: field.type,
          page: field.page,
          positionX: field.positionX,
          positionY: field.positionY,
          width: field.width,
          height: field.height,
          customText: '',
          inserted: false,
          fieldMeta: field.fieldMeta,
        })),
      );
    });

    await tx.field.createMany({
      data: nonDirectRecipientFieldsToCreate.map((field) => ({
        ...field,
        fieldMeta: field.fieldMeta ? ZFieldMetaSchema.parse(field.fieldMeta) : undefined,
      })),
    });

    // Create the direct recipient and their non signature fields.
    const createdDirectRecipient = await tx.recipient.create({
      data: {
        envelopeId: createdEnvelope.id,
        email: directRecipientEmail,
        name: directRecipientName,
        authOptions: createRecipientAuthOptions({
          accessAuth: directTemplateRecipientAuthOptions.accessAuth,
          actionAuth: directTemplateRecipientAuthOptions.actionAuth,
        }),
        role: directTemplateRecipient.role,
        token: nanoid(),
        signingStatus: SigningStatus.SIGNED,
        sendStatus: SendStatus.SENT,
        signedAt: initialRequestTime,
        signingOrder: resolveSigningOrder(directTemplateRecipient.id),
        unverifiedEmailAt: isDirectRecipientEmailVerified ? null : initialRequestTime,
        fields: {
          createMany: {
            data: directTemplateNonSignatureFields.map(({ templateField, customText }) => {
              let inserted = true;

              // Custom logic for V2 to only insert if values exist.
              if (directTemplateEnvelope.internalVersion === 2) {
                inserted = customText !== '';
              }

              return {
                envelopeId: createdEnvelope.id,
                envelopeItemId: oldEnvelopeItemToNewEnvelopeItemIdMap[templateField.envelopeItemId],
                type: templateField.type,
                page: templateField.page,
                positionX: templateField.positionX,
                positionY: templateField.positionY,
                width: templateField.width,
                height: templateField.height,
                customText: customText ?? '',
                inserted,
                fieldMeta: templateField.fieldMeta || Prisma.JsonNull,
              };
            }),
          },
        },
      },
      include: {
        fields: true,
      },
    });

    // Create any direct recipient signature fields.
    // Note: It's done like this because we can't nest things in createMany.
    const createdDirectRecipientSignatureFields: CreatedDirectRecipientField[] = await Promise.all(
      directTemplateSignatureFields.map(async ({ templateField, signature, derivedRecipientActionAuth }) => {
        if (!signature) {
          throw new Error('Not possible.');
        }

        const field = await tx.field.create({
          data: {
            envelopeId: createdEnvelope.id,
            envelopeItemId: oldEnvelopeItemToNewEnvelopeItemIdMap[templateField.envelopeItemId],
            recipientId: createdDirectRecipient.id,
            type: templateField.type,
            page: templateField.page,
            positionX: templateField.positionX,
            positionY: templateField.positionY,
            width: templateField.width,
            height: templateField.height,
            customText: '',
            inserted: true,
            fieldMeta: templateField.fieldMeta || Prisma.JsonNull,
            signature: {
              create: {
                recipientId: createdDirectRecipient.id,
                signatureImageAsBase64: signature.signatureImageAsBase64,
                typedSignature: signature.typedSignature,
              },
            },
          },
          include: {
            signature: true,
          },
        });

        return {
          field,
          derivedRecipientActionAuth,
        };
      }),
    );

    const createdDirectRecipientFields: CreatedDirectRecipientField[] = [
      ...createdDirectRecipient.fields.map((field) => ({
        field,
        derivedRecipientActionAuth: undefined,
      })),
      ...createdDirectRecipientSignatureFields,
    ];

    /**
     * Create the following audit logs.
     * - DOCUMENT_CREATED
     * - DOCUMENT_FIELD_INSERTED
     * - DOCUMENT_RECIPIENT_COMPLETED
     */
    const auditLogsToCreate: CreateDocumentAuditLogDataResponse[] = [
      createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_CREATED,
        envelopeId: createdEnvelope.id,
        user: {
          id: user?.id,
          name: user?.name,
          email: directRecipientEmail,
        },
        metadata: requestMetadata,
        data: {
          title: createdEnvelope.title,
          source: {
            type: DocumentSource.TEMPLATE_DIRECT_LINK,
            templateId: directTemplateEnvelopeLegacyId,
            directRecipientEmail,
          },
        },
      }),
      createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_OPENED,
        envelopeId: createdEnvelope.id,
        user: {
          id: user?.id,
          name: user?.name,
          email: directRecipientEmail,
        },
        metadata: requestMetadata,
        data: {
          recipientEmail: createdDirectRecipient.email,
          recipientId: createdDirectRecipient.id,
          recipientName: createdDirectRecipient.name,
          recipientRole: createdDirectRecipient.role,
          accessAuth: derivedRecipientAccessAuth || undefined,
        },
      }),
      // Solid Ten: a calculated field is written by the server (DOCUMENT_FIELD_CALCULATED), not by the visitor.
      ...createdDirectRecipientFields
        .filter(({ field }) => !isCalculatedField(field))
        .map(({ field, derivedRecipientActionAuth }) =>
          createDocumentAuditLogData({
            type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_FIELD_INSERTED,
            envelopeId: createdEnvelope.id,
            user: {
              id: user?.id,
              name: user?.name,
              email: directRecipientEmail,
            },
            metadata: requestMetadata,
            data: {
              recipientEmail: createdDirectRecipient.email,
              recipientId: createdDirectRecipient.id,
              recipientName: createdDirectRecipient.name,
              recipientRole: createdDirectRecipient.role,
              fieldId: field.secondaryId,
              field: match(field.type)
                .with(FieldType.SIGNATURE, FieldType.FREE_SIGNATURE, (type) => ({
                  type,
                  data: field.signature?.signatureImageAsBase64 || field.signature?.typedSignature || '',
                }))
                .with(
                  FieldType.DATE,
                  FieldType.EMAIL,
                  FieldType.INITIALS,
                  FieldType.NAME,
                  FieldType.TEXT,
                  FieldType.NUMBER,
                  FieldType.CHECKBOX,
                  FieldType.DROPDOWN,
                  FieldType.RADIO,
                  FieldType.FILE,
                  (type) => ({
                    type,
                    data: field.customText,
                  }),
                )
                .exhaustive(),
              fieldSecurity: derivedRecipientActionAuth
                ? {
                    type: derivedRecipientActionAuth,
                  }
                : undefined,
            },
          }),
        ),
      createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_COMPLETED,
        envelopeId: createdEnvelope.id,
        user: {
          id: user?.id,
          name: user?.name,
          email: directRecipientEmail,
        },
        metadata: requestMetadata,
        data: {
          recipientEmail: createdDirectRecipient.email,
          recipientId: createdDirectRecipient.id,
          recipientName: createdDirectRecipient.name,
          recipientRole: createdDirectRecipient.role,
          actionAuth: createdDirectRecipient.authOptions?.actionAuth ?? [],
        },
      }),
    ];

    if (nextSigner) {
      const pendingRecipients = await tx.recipient.findMany({
        select: {
          id: true,
          signingOrder: true,
          signingStatus: true,
          name: true,
          email: true,
          role: true,
        },
        where: {
          envelopeId: createdEnvelope.id,
          signingStatus: {
            not: SigningStatus.SIGNED,
          },
          role: {
            not: RecipientRole.CC,
          },
        },
        // Composite sort so our next recipient is always the one with the lowest signing order or id
        // if there is a tie.
        orderBy: [{ signingOrder: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      });

      const nextRecipients = getRecipientsInActiveSigningStep(pendingRecipients);

      // The direct recipient can share a step with other recipients (a signing
      // group). Those peers are still pending, so without this check they would
      // look like the "next" step and be dictated over — dictation may only
      // affect a strictly later step.
      const hasCompletedCurrentStep = nextRecipients.every((pendingRecipient) =>
        isRecipientBefore(createdDirectRecipient, pendingRecipient),
      );

      // Dictation can only apply when the next step is a single recipient.
      const nextRecipient = hasCompletedCurrentStep && nextRecipients.length === 1 ? nextRecipients[0] : null;

      if (nextRecipient && documentMeta.allowDictateNextSigner) {
        auditLogsToCreate.push(
          createDocumentAuditLogData({
            type: DOCUMENT_AUDIT_LOG_TYPE.RECIPIENT_UPDATED,
            envelopeId: createdEnvelope.id,
            user: {
              name: user?.name || directRecipientName || '',
              email: user?.email || directRecipientEmail,
            },
            metadata: requestMetadata,
            data: {
              recipientEmail: nextRecipient.email,
              recipientName: nextRecipient.name,
              recipientId: nextRecipient.id,
              recipientRole: nextRecipient.role,
              changes: [
                {
                  type: RECIPIENT_DIFF_TYPE.NAME,
                  from: nextRecipient.name,
                  to: nextSigner.name,
                },
                {
                  type: RECIPIENT_DIFF_TYPE.EMAIL,
                  from: nextRecipient.email,
                  to: nextSigner.email.toLowerCase(),
                },
              ],
            },
          }),
        );

        await tx.recipient.update({
          where: { id: nextRecipient.id },
          data: {
            name: nextSigner.name,
            email: nextSigner.email.toLowerCase(),
          },
        });
      }
    }

    // Solid Ten: the calculated values are written between the field entries and the
    // completion, so the audit trail shows them before the recipient completed.
    const completedIndex = auditLogsToCreate.findIndex(
      (auditLog) => auditLog.type === DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_RECIPIENT_COMPLETED,
    );

    await tx.documentAuditLog.createMany({
      data: auditLogsToCreate.slice(0, completedIndex),
    });

    await applyFieldLogic({
      tx,
      envelopeId: createdEnvelope.id,
      recipientId: createdDirectRecipient.id,
      user: { name: createdDirectRecipient.name, email: createdDirectRecipient.email },
      requestMetadata: requestMetadata.requestMetadata,
    });

    // One millisecond later than anything written so far, so no timestamp tie can reorder them.
    const completedAt = new Date(Date.now() + 1);

    await tx.documentAuditLog.createMany({
      data: auditLogsToCreate.slice(completedIndex).map((auditLog) => ({ ...auditLog, createdAt: completedAt })),
    });

    await hooks?.onCreated?.({
      tx,
      envelopeId: createdEnvelope.id,
      recipientId: createdDirectRecipient.id,
      recipientName: createdDirectRecipient.name,
      recipientEmail: createdDirectRecipient.email,
    });

    const templateAttachments = await tx.envelopeAttachment.findMany({
      where: {
        envelopeId: directTemplateEnvelope.id,
      },
    });

    if (templateAttachments.length > 0) {
      await tx.envelopeAttachment.createMany({
        data: templateAttachments.map((attachment) => ({
          envelopeId: createdEnvelope.id,
          type: attachment.type,
          label: attachment.label,
          data: attachment.data,
        })),
      });
    }

    return {
      createdEnvelope,
      token: createdDirectRecipient.token,
      recipientId: createdDirectRecipient.id,
    };
  });

  const emailSettings = extractDerivedDocumentEmailSettings(documentMeta);

  if (emailSettings.ownerDocumentCreated) {
    await jobs.triggerJob({
      name: 'send.document.created.from.direct.template.email',
      payload: {
        envelopeId: createdEnvelope.id,
        recipientId,
      },
    });
  }

  try {
    // This handles sending emails and sealing the document if required.
    await sendDocument({
      id: {
        type: 'envelopeId',
        id: createdEnvelope.id,
      },
      userId: createdEnvelope.userId,
      teamId: createdEnvelope.teamId,
      requestMetadata,
    });

    // Refetch envelope so we get the final data.
    const refetchedEnvelope = await prisma.envelope.findFirstOrThrow({
      where: {
        id: createdEnvelope.id,
      },
      include: {
        documentMeta: true,
        recipients: true,
      },
    });

    await triggerWebhook({
      event: WebhookTriggerEvents.DOCUMENT_SIGNED,
      data: ZWebhookDocumentSchema.parse(mapEnvelopeToWebhookDocumentPayload(refetchedEnvelope)),
      userId: refetchedEnvelope.userId,
      teamId: refetchedEnvelope.teamId ?? undefined,
    });
  } catch (err) {
    console.error('[CREATE_DOCUMENT_FROM_DIRECT_TEMPLATE]:', err);

    // Don't launch an error since the document has already been created.
    // Log and reseal as required until we configure middleware.
  }

  return {
    token,
    envelopeId: createdEnvelope.id,
    documentId: incrementedDocumentId.documentId,
    recipientId,
  };
};
