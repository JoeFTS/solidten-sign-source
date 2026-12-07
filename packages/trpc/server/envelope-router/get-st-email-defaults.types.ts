import { z } from 'zod';

export const ZGetStEmailDefaultsRequestSchema = z.object({
  envelopeId: z.string(),
});

export const ZGetStEmailDefaultsResponseSchema = z.object({
  isReplyToSenderEnabled: z.boolean(),
  senderReplyTo: z.string().nullable(),
  standardSubject: z.string().nullable(),
  standardMessage: z.string().nullable(),
  builtInSubject: z.string(),
  builtInMessage: z.string(),
});

export type TGetStEmailDefaultsRequest = z.infer<typeof ZGetStEmailDefaultsRequestSchema>;
export type TGetStEmailDefaultsResponse = z.infer<typeof ZGetStEmailDefaultsResponseSchema>;
