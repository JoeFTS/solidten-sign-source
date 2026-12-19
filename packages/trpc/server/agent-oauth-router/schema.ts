import { AGENT_SCOPES } from '@documenso/lib/constants/agent-token';
import { z } from 'zod';

const ZAgentScopeSchema = z.enum(AGENT_SCOPES);

/** The sign-in request exactly as it arrived in the address of the consent page. */
export const ZAgentOAuthAuthorizeParamsSchema = z.object({
  clientId: z.string().max(200).nullable(),
  redirectUri: z.string().max(2000).nullable(),
  responseType: z.string().max(100).nullable(),
  codeChallenge: z.string().max(200).nullable(),
  codeChallengeMethod: z.string().max(20).nullable(),
  scope: z.string().max(1000).nullable(),
  state: z.string().max(2000).nullable(),
  resource: z.string().max(2000).nullable(),
});

export const ZApproveAgentOAuthRequestSchema = z.object({
  request: ZAgentOAuthAuthorizeParamsSchema,
  teamId: z.number(),
  scopes: z.array(ZAgentScopeSchema).min(1),
  name: z.string().max(60).optional(),
  // The current 2FA code when 2FA is on (credential step-up, as for agent tokens).
  twoFactorCode: z.string().max(64).optional(),
});

export const ZApproveAgentOAuthResponseSchema = z.object({ redirectUrl: z.string() });

export const ZDenyAgentOAuthRequestSchema = z.object({ request: ZAgentOAuthAuthorizeParamsSchema });

export const ZDenyAgentOAuthResponseSchema = z.object({ redirectUrl: z.string().nullable() });

export const ZGetAgentOAuthInfoResponseSchema = z.object({ enabled: z.boolean() });

export const ZGetOwnAgentConnectionsResponseSchema = z.array(
  z.object({
    id: z.number(),
    name: z.string(),
    scopes: z.array(ZAgentScopeSchema),
    createdAt: z.date(),
    lastUsedAt: z.date().nullable(),
    oauthClientName: z.string().nullable(),
    teamName: z.string(),
  }),
);

export const ZRevokeOwnAgentConnectionRequestSchema = z.object({ agentTokenId: z.number() });

export type TGetOwnAgentConnectionsResponse = z.infer<typeof ZGetOwnAgentConnectionsResponseSchema>;
