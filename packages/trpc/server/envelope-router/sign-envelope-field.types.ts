import { ZRecipientActionAuthSchema } from '@documenso/lib/types/document-auth';
import { ZFieldSchema } from '@documenso/lib/types/field';
import { SIGNATURE_IMAGE_MAX_LENGTH } from '@documenso/lib/utils/signer-input-limits';
import { FieldType } from '@documenso/prisma/client';
import SignatureSchema from '@documenso/prisma/generated/zod/modelSchema/SignatureSchema';
import { z } from 'zod';

// Solid Ten Sign (audit 2, A2-3/A2-43): the largest value (an image); checkFieldValue applies the
// limit of each field type.
const zSignerValue = z.string().max(SIGNATURE_IMAGE_MAX_LENGTH).nullable();

export const ZSignEnvelopeFieldValue = z.discriminatedUnion('type', [
  z.object({
    type: z.literal(FieldType.CHECKBOX),
    value: z.array(z.number()).describe('The indices of the selected options'),
  }),
  z.object({
    type: z.literal(FieldType.RADIO),
    value: z.number().nullable().describe('The index of the selected option'),
  }),
  z.object({
    type: z.literal(FieldType.NUMBER),
    value: zSignerValue,
  }),
  z.object({
    type: z.literal(FieldType.EMAIL),
    value: zSignerValue,
  }),
  z.object({
    type: z.literal(FieldType.NAME),
    value: zSignerValue,
  }),
  z.object({
    type: z.literal(FieldType.INITIALS),
    value: zSignerValue,
  }),
  z.object({
    type: z.literal(FieldType.TEXT),
    value: zSignerValue,
  }),
  z.object({
    type: z.literal(FieldType.DROPDOWN),
    value: zSignerValue,
  }),
  z.object({
    type: z.literal(FieldType.DATE),
    value: z.boolean(),
  }),
  z.object({
    type: z.literal(FieldType.SIGNATURE),
    value: zSignerValue,
  }),
]);

export const ZSignEnvelopeFieldRequestSchema = z.object({
  token: z.string(),
  fieldId: z.number(),
  fieldValue: ZSignEnvelopeFieldValue,
  authOptions: ZRecipientActionAuthSchema.optional(),
});

export const ZSignEnvelopeFieldResponseSchema = z.object({
  signedField: ZFieldSchema.omit({
    templateId: true,
    documentId: true,
  }).extend({
    signature: SignatureSchema.nullish(),
  }),
  // Other fields of the recipient whose stored values the field rules changed.
  affectedFields: z
    .array(
      ZFieldSchema.omit({
        templateId: true,
        documentId: true,
      }),
    )
    .optional(),
});

export type TSignEnvelopeFieldValue = z.infer<typeof ZSignEnvelopeFieldValue>;
export type TSignEnvelopeFieldRequest = z.infer<typeof ZSignEnvelopeFieldRequestSchema>;
export type TSignEnvelopeFieldResponse = z.infer<typeof ZSignEnvelopeFieldResponseSchema>;
