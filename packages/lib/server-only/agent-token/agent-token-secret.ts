import { randomBytes } from 'node:crypto';

import { AGENT_OAUTH_ACCESS_TOKEN_PREFIX } from '../../constants/agent-oauth';
import { AGENT_TOKEN_PREFIX } from '../../constants/agent-token';
import { hashString } from '../auth/hash';

/**
 * Solid Ten Sign: the secret of an agent token.
 *
 * 256 random bits, and only the SHA-512 hash is stored. No public-key signature is part of
 * the token, so there is nothing here for a quantum computer to break: a search of a 256-bit
 * secret stays out of reach, and SHA-512 keeps its preimage strength.
 */
export const AGENT_TOKEN_RANDOM_BYTES = 32;

/** How many characters of a token the settings page shows, so an owner can tell tokens apart. */
export const AGENT_TOKEN_DISPLAY_LENGTH = AGENT_TOKEN_PREFIX.length + 4;

export const generateAgentTokenSecret = () => {
  const token = `${AGENT_TOKEN_PREFIX}${randomBytes(AGENT_TOKEN_RANDOM_BYTES).toString('base64url')}`;

  return {
    token,
    tokenHash: hashAgentToken(token),
    tokenPrefix: token.slice(0, AGENT_TOKEN_DISPLAY_LENGTH),
  };
};

export const hashAgentToken = (token: string) => hashString(token);

/** Reads the token from an Authorization header. Only `Bearer agt_...` is accepted. */
export const readAgentBearerToken = (authorizationHeader: string | null | undefined): string | null => {
  const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec((authorizationHeader ?? '').trim());

  if (!match || !match[1].startsWith(AGENT_TOKEN_PREFIX)) {
    return null;
  }

  return match[1];
};

/**
 * Reads the token from an `X-Api-Key` header, for clients that ask a person for "header name
 * and key value" and add no "Bearer" (Microsoft Copilot Studio and others). The value is the
 * bare token; "Bearer agt_..." is accepted too. Only an agent token is accepted.
 */
export const readAgentApiKeyHeader = (apiKeyHeader: string | null | undefined): string | null => {
  const value = (apiKeyHeader ?? '').trim();

  return readAgentBearerToken(value.startsWith('Bearer ') ? value : `Bearer ${value}`);
};

/** Reads the access token of a browser sign-in connection. Only `Bearer ago_...` is accepted. */
export const readAgentOAuthBearerToken = (authorizationHeader: string | null | undefined): string | null => {
  const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec((authorizationHeader ?? '').trim());

  if (!match || !match[1].startsWith(AGENT_OAUTH_ACCESS_TOKEN_PREFIX)) {
    return null;
  }

  return match[1];
};
