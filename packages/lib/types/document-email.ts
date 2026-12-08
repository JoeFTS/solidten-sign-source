import type { DocumentMeta } from '@prisma/client';
import { DocumentDistributionMethod } from '@prisma/client';
import { z } from 'zod';

export enum DocumentEmailEvents {
  RecipientSigningRequest = 'recipientSigningRequest',
  RecipientRemoved = 'recipientRemoved',
  RecipientSigned = 'recipientSigned',
  DocumentPending = 'documentPending',
  DocumentCompleted = 'documentCompleted',
  DocumentDeleted = 'documentDeleted',
  OwnerDocumentCompleted = 'ownerDocumentCompleted',
  OwnerRecipientExpired = 'ownerRecipientExpired',
  OwnerDocumentCreated = 'ownerDocumentCreated',
}

// Solid Ten Sign: the object without the fallback, for requests (ZDocumentEmailSettingsRequestSchema).
const ZDocumentEmailSettingsObjectSchema = z
  .object({
    recipientSigningRequest: z
      .boolean()
      .describe('Whether to send an email to all recipients that the document is ready for them to sign.')
      .default(true),
    recipientRemoved: z
      .boolean()
      .describe('Whether to send an email to the recipient who was removed from a pending document.')
      .default(true),
    recipientSigned: z
      .boolean()
      .describe('Whether to send an email to the document owner when a recipient has signed the document.')
      .default(true),
    documentPending: z
      .boolean()
      .describe(
        'Whether to send an email to the recipient who has just signed the document indicating that there are still other recipients who need to sign the document. This will only be sent if the document is still pending after the recipient has signed.',
      )
      .default(true),
    documentCompleted: z
      .boolean()
      .describe('Whether to send an email to all recipients when the document is complete.')
      .default(true),
    documentDeleted: z
      .boolean()
      .describe('Whether to send an email to all recipients if a pending document has been deleted.')
      .default(true),
    ownerDocumentCompleted: z
      .boolean()
      .describe('Whether to send an email to the document owner when the document is complete.')
      .default(true),
    ownerRecipientExpired: z
      .boolean()
      .describe("Whether to send an email to the document owner when a recipient's signing window has expired.")
      .default(true),
    ownerDocumentCreated: z
      .boolean()
      .describe('Whether to send an email to the document owner when a document is created from a direct template.')
      .default(true),
    // Solid Ten: optional, not defaulted, so a caller that leaves it out keeps the stored or team value (st-link-only.ts).
    // Literals, not z.boolean(): the OpenAPI adapter coerces booleans, which turns "false" into true.
    completedCopyLinkOnly: z
      .union([z.literal(true), z.literal(false)])
      .describe(
        'Confidential: the completion emails carry a link to download the signed document instead of the attached PDF, for every recipient and the owner.',
      )
      .optional(),
  })
  .strip();

export const ZDocumentEmailSettingsSchema = ZDocumentEmailSettingsObjectSchema.catch(() => ({
  ...DEFAULT_DOCUMENT_EMAIL_SETTINGS,
}));

export type TDocumentEmailSettings = z.infer<typeof ZDocumentEmailSettingsSchema>;

/**
 * Solid Ten Sign: the API form. The stored form above falls back to the defaults on any bad value,
 * which would quietly drop a confidential document's link-only choice (and attach the PDF); a
 * request with a bad value is refused instead.
 */
export const ZDocumentEmailSettingsRequestSchema = ZDocumentEmailSettingsObjectSchema;

const readRawLinkOnly = (input: unknown) =>
  typeof input === 'object' && input !== null
    ? (input as { completedCopyLinkOnly?: unknown }).completedCopyLinkOnly
    : undefined;

/**
 * Solid Ten Sign: for the routes that keep upstream's lenient email settings (API v1, embedding).
 * The other keys behave as upstream (any bad value resets them all to the defaults), but a
 * non-boolean `completedCopyLinkOnly` is refused, and a valid one survives that reset.
 */
export const ZDocumentEmailSettingsLenientRequestSchema = z.preprocess(
  (input, ctx) => {
    const linkOnly = readRawLinkOnly(input);

    if (linkOnly !== undefined && typeof linkOnly !== 'boolean') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['completedCopyLinkOnly'],
        message: 'completedCopyLinkOnly must be true or false',
      });
    }

    return input;
  },
  ZDocumentEmailSettingsObjectSchema.catch(({ input }) => {
    const linkOnly = readRawLinkOnly(input);

    return typeof linkOnly === 'boolean'
      ? { ...DEFAULT_DOCUMENT_EMAIL_SETTINGS, completedCopyLinkOnly: linkOnly }
      : { ...DEFAULT_DOCUMENT_EMAIL_SETTINGS };
  }),
  // The preprocess step types its input as unknown; callers still send the settings object.
) as unknown as z.ZodType<TDocumentEmailSettings, z.ZodTypeDef, z.input<typeof ZDocumentEmailSettingsObjectSchema>>;

/**
 * Solid Ten Sign: API v1 "create document from template" takes no email settings upstream. Only
 * the link-only choice is read there; every other key stays ignored, as before.
 */
export const ZDocumentEmailSettingsLinkOnlyChoiceSchema = z.preprocess(
  // Not an object: ignored, as upstream ignored the whole key on this route.
  (input) => (typeof input === 'object' && input !== null && !Array.isArray(input) ? input : undefined),
  z.object({ completedCopyLinkOnly: z.boolean().optional() }).optional(),
) as unknown as z.ZodType<{ completedCopyLinkOnly?: boolean } | undefined, z.ZodTypeDef, unknown>;

export const extractDerivedDocumentEmailSettings = (documentMeta?: DocumentMeta | null): TDocumentEmailSettings => {
  const emailSettings = ZDocumentEmailSettingsSchema.parse(documentMeta?.emailSettings ?? {});

  if (!documentMeta?.distributionMethod || documentMeta?.distributionMethod === DocumentDistributionMethod.EMAIL) {
    return emailSettings;
  }

  return {
    recipientSigningRequest: false,
    recipientRemoved: false,
    recipientSigned: false,
    documentPending: false,
    documentCompleted: false,
    documentDeleted: false,
    ownerDocumentCompleted: emailSettings.ownerDocumentCompleted,
    ownerRecipientExpired: emailSettings.ownerRecipientExpired,
    ownerDocumentCreated: emailSettings.ownerDocumentCreated,
    completedCopyLinkOnly: emailSettings.completedCopyLinkOnly,
  };
};

export const DEFAULT_DOCUMENT_EMAIL_SETTINGS: TDocumentEmailSettings = {
  recipientSigningRequest: true,
  recipientRemoved: true,
  recipientSigned: true,
  documentPending: true,
  documentCompleted: true,
  documentDeleted: true,
  ownerDocumentCompleted: true,
  ownerRecipientExpired: true,
  ownerDocumentCreated: true,
};
