import { z } from 'zod';

export const ZMarkDocumentOpenedWithTokenRequestSchema = z.object({
  token: z.string().min(1).max(255),
});

export const ZMarkDocumentOpenedWithTokenResponseSchema = z.object({
  isOpened: z.boolean(),
});

export type TMarkDocumentOpenedWithTokenRequest = z.infer<typeof ZMarkDocumentOpenedWithTokenRequestSchema>;
export type TMarkDocumentOpenedWithTokenResponse = z.infer<typeof ZMarkDocumentOpenedWithTokenResponseSchema>;
