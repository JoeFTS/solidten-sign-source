import { ZNameSchema } from '@documenso/lib/types/name';
import { z } from 'zod';

export const ZCreateApiTokenRequestSchema = z.object({
  teamId: z.number(),
  tokenName: ZNameSchema,
  expirationDate: z.string().nullable(),
  // Solid Ten Sign (A2-16): the current 2FA code when 2FA is on (credential step-up).
  twoFactorCode: z.string().max(64).optional(),
});

export const ZCreateApiTokenResponseSchema = z.object({
  id: z.number(),
  token: z.string(),
});
