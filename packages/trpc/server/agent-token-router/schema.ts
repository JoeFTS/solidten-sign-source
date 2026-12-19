import { AGENT_SCOPES } from '@documenso/lib/constants/agent-token';
import { ZNameSchema } from '@documenso/lib/types/name';
import { z } from 'zod';

export const ZAgentScopeSchema = z.enum(AGENT_SCOPES);

export const ZAgentTokenExpirySchema = z.enum(['ONE_WEEK', 'ONE_MONTH', 'THREE_MONTHS', 'SIX_MONTHS', 'ONE_YEAR']);

export const ZCreateAgentTokenRequestSchema = z.object({
  teamId: z.number(),
  name: ZNameSchema,
  scopes: z.array(ZAgentScopeSchema).min(1),
  expiresIn: ZAgentTokenExpirySchema.nullable(),
  // The current 2FA code when 2FA is on (credential step-up, as for API tokens).
  twoFactorCode: z.string().max(64).optional(),
});

export const ZCreateAgentTokenResponseSchema = z.object({
  id: z.number(),
  token: z.string(),
});

export const ZGetAgentTokensRequestSchema = z.void();

export const ZGetAgentTokensResponseSchema = z.array(
  z.object({
    id: z.number(),
    name: z.string(),
    tokenPrefix: z.string(),
    scopes: z.array(ZAgentScopeSchema),
    createdByName: z.string().nullable(),
    createdAt: z.date(),
    expiresAt: z.date().nullable(),
    lastUsedAt: z.date().nullable(),
    revokedAt: z.date().nullable(),
    // Set for a connection made by browser sign-in: the name the program gave itself.
    oauthClientName: z.string().nullable(),
  }),
);

export const ZUpdateAgentTokenRequestSchema = z.object({
  teamId: z.number(),
  agentTokenId: z.number(),
  name: ZNameSchema.optional(),
  scopes: z.array(ZAgentScopeSchema).min(1).optional(),
  // Adding a permission is a credential change; the 2FA code is needed when 2FA is on.
  twoFactorCode: z.string().max(64).optional(),
});

export const ZRevokeAgentTokenRequestSchema = z.object({
  teamId: z.number(),
  agentTokenId: z.number(),
});

export type TCreateAgentTokenRequest = z.infer<typeof ZCreateAgentTokenRequestSchema>;
export type TGetAgentTokensResponse = z.infer<typeof ZGetAgentTokensResponseSchema>;
