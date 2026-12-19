import { prisma } from '@documenso/prisma';
import { z } from 'zod';

import {
  AGENT_OAUTH_CLIENT_ID_PREFIX,
  AGENT_OAUTH_CLIENT_SECRET_PREFIX,
  AGENT_OAUTH_MAX_REDIRECT_URIS,
  AGENT_OAUTH_MAX_URI_LENGTH,
  AGENT_OAUTH_UNUSED_CLIENT_TTL_MS,
  isAllowedRedirectUri,
} from '../../constants/agent-oauth';
import { AgentOAuthError } from './oauth-error';
import { generateOAuthClientId, generateOAuthSecret, hashOAuthSecret, safeEqual } from './oauth-secrets';

/**
 * Solid Ten Sign: programs that ask for the browser sign-in (OAuth clients).
 *
 * A program registers itself (RFC 7591). Anyone can do that, so a registration gives no
 * right at all: it only stores a name and the return addresses, and each return address must
 * be on the allow-list (`constants/agent-oauth.ts`). Access starts when a person allows it.
 */
const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'] as const;

type AuthMethod = (typeof AUTH_METHODS)[number];

const ZRegistrationSchema = z.object({
  redirect_uris: z.array(z.string().min(1).max(AGENT_OAUTH_MAX_URI_LENGTH)).min(1).max(AGENT_OAUTH_MAX_REDIRECT_URIS),
  client_name: z.string().max(200).optional(),
  token_endpoint_auth_method: z.string().max(40).optional(),
  grant_types: z.array(z.string().max(60)).max(10).optional(),
  response_types: z.array(z.string().max(60)).max(10).optional(),
});

/** A name for the consent page: one line, no control characters, at most 60 characters. */
export const cleanClientName = (value: string | undefined | null) => {
  const cleaned = (value ?? '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to remove them.
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();

  return cleaned || 'Assistant';
};

export const registerAgentOAuthClient = async (body: unknown) => {
  const parsed = ZRegistrationSchema.safeParse(body);

  if (!parsed.success) {
    throw new AgentOAuthError(
      'invalid_client_metadata',
      'Send JSON with "redirect_uris" (1 to 10 addresses) and, if you like, "client_name".',
    );
  }

  const { redirect_uris, client_name, token_endpoint_auth_method, grant_types, response_types } = parsed.data;

  const refused = redirect_uris.find((uri) => !isAllowedRedirectUri(uri));

  if (refused !== undefined) {
    throw new AgentOAuthError(
      'invalid_redirect_uri',
      'This Solid Ten Sign does not send a sign-in result to that address. It accepts the return addresses of known assistants and of a program on your own computer (http://localhost or http://127.0.0.1). The server admin can add an address with NEXT_PRIVATE_ST_AGENT_OAUTH_REDIRECT_URIS.',
    );
  }

  const method = (token_endpoint_auth_method ?? 'none') as AuthMethod;

  if (!AUTH_METHODS.includes(method)) {
    throw new AgentOAuthError(
      'invalid_client_metadata',
      `token_endpoint_auth_method must be one of: ${AUTH_METHODS.join(', ')}.`,
    );
  }

  if (grant_types && !grant_types.includes('authorization_code')) {
    throw new AgentOAuthError('invalid_client_metadata', 'grant_types must include "authorization_code".');
  }

  if (response_types && !response_types.includes('code')) {
    throw new AgentOAuthError('invalid_client_metadata', 'response_types must include "code".');
  }

  // Housekeeping: a program that registered and never finished a sign-in is not kept.
  await prisma.agentOAuthClient.deleteMany({
    where: { lastUsedAt: null, createdAt: { lt: new Date(Date.now() - AGENT_OAUTH_UNUSED_CLIENT_TTL_MS) } },
  });

  const secret = method === 'none' ? null : generateOAuthSecret(AGENT_OAUTH_CLIENT_SECRET_PREFIX);

  const client = await prisma.agentOAuthClient.create({
    data: {
      id: generateOAuthClientId(AGENT_OAUTH_CLIENT_ID_PREFIX),
      name: cleanClientName(client_name),
      redirectUris: [...new Set(redirect_uris)],
      tokenEndpointAuthMethod: method,
      clientSecretHash: secret?.hash ?? null,
    },
  });

  return {
    client_id: client.id,
    client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
    client_name: client.name,
    redirect_uris: client.redirectUris,
    token_endpoint_auth_method: method,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    ...(secret ? { client_secret: secret.value, client_secret_expires_at: 0 } : {}),
  };
};

export const getAgentOAuthClient = async (clientId: string | null | undefined) => {
  if (!clientId || clientId.length > 100) {
    return null;
  }

  return await prisma.agentOAuthClient.findUnique({ where: { id: clientId } });
};

/**
 * The program that calls the token endpoint. A program that registered with a secret must
 * send it; a public program (no secret) is tied to its sign-in by PKCE instead.
 */
export const authenticateAgentOAuthClient = async ({
  clientId,
  clientSecret,
}: {
  clientId: string | null | undefined;
  clientSecret: string | null | undefined;
}) => {
  const client = await getAgentOAuthClient(clientId);

  if (!client) {
    throw new AgentOAuthError('invalid_client', 'Unknown client_id. Register the program again.', 401);
  }

  if (client.clientSecretHash) {
    if (!clientSecret || !safeEqual(hashOAuthSecret(clientSecret), client.clientSecretHash)) {
      throw new AgentOAuthError('invalid_client', 'The client secret is missing or wrong.', 401);
    }
  }

  return client;
};
