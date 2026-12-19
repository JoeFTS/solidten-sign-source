import { env } from '../utils/env';
import { IS_AGENT_MCP_ENABLED } from './agent-mcp';
import { type AgentScope, DEFAULT_AGENT_SCOPES, normalizeAgentScopes } from './agent-token';
import { NEXT_PUBLIC_WEBAPP_URL } from './app';

/**
 * Solid Ten Sign: browser sign-in for agents (OAuth 2.1 authorization code with PKCE).
 *
 * Some assistants cannot take a pasted agent token; they open a Solid Ten Sign page where a
 * person signs in and allows the connection. The result is an agent like any other: one team,
 * the same permissions, the same rules (agents prepare, people send and sign).
 *
 * Off unless `NEXT_PRIVATE_ST_AGENT_OAUTH_ENABLED` is "true" and the agent endpoint is on.
 */
export const IS_AGENT_OAUTH_ENABLED = () =>
  IS_AGENT_MCP_ENABLED() && env('NEXT_PRIVATE_ST_AGENT_OAUTH_ENABLED') === 'true';

export const AGENT_OAUTH_ACCESS_TOKEN_PREFIX = 'ago_';
export const AGENT_OAUTH_REFRESH_TOKEN_PREFIX = 'agr_';
export const AGENT_OAUTH_CODE_PREFIX = 'agc_';
export const AGENT_OAUTH_CLIENT_ID_PREFIX = 'stc_';
export const AGENT_OAUTH_CLIENT_SECRET_PREFIX = 'scs_';

/** The one-time code from the consent page. The assistant exchanges it at once. */
export const AGENT_OAUTH_CODE_TTL_MS = 2 * 60 * 1000;
export const AGENT_OAUTH_ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
/** A connection that is not used for this long ends; each use starts the time again. */
export const AGENT_OAUTH_REFRESH_TOKEN_TTL_MS = 60 * 24 * 60 * 60 * 1000;
/**
 * A refresh token is replaced at each use. A second use of an old one after this time means
 * the token was copied, and the connection is revoked. Inside this time it is a repeated
 * request (a retry after a lost answer) and is only refused.
 */
export const AGENT_OAUTH_REFRESH_REUSE_GRACE_MS = 60 * 1000;
/**
 * How many replaced refresh tokens of one connection are remembered, to notice a copy that is
 * used later. A program that refreshes each hour makes 1,440 in the 60 days a token lives.
 */
export const AGENT_OAUTH_REPLACED_ROWS_KEPT = 2000;
/** A registered program that never completed a sign-in is removed after this time. */
export const AGENT_OAUTH_UNUSED_CLIENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const AGENT_OAUTH_MAX_REDIRECT_URIS = 10;
export const AGENT_OAUTH_MAX_URI_LENGTH = 2000;

/** The issuer: the address of this Solid Ten Sign, without a trailing slash. */
export const getAgentOAuthIssuer = () => NEXT_PUBLIC_WEBAPP_URL().replace(/\/+$/, '');

/** The protected resource: the agent endpoint. Tokens are issued for this address only. */
export const getAgentOAuthResource = () => `${getAgentOAuthIssuer()}/api/mcp`;

export const getAgentOAuthResourceMetadataUrl = () => {
  const issuer = new URL(getAgentOAuthIssuer());

  return `${issuer.origin}/.well-known/oauth-protected-resource${issuer.pathname.replace(/\/+$/, '')}/api/mcp`;
};

export const getAgentOAuthEndpoints = () => {
  const issuer = getAgentOAuthIssuer();

  return {
    authorization: `${issuer}/oauth/authorize`,
    token: `${issuer}/api/mcp/oauth/token`,
    registration: `${issuer}/api/mcp/oauth/register`,
    revocation: `${issuer}/api/mcp/oauth/revoke`,
  };
};

/** True when `value` names the agent endpoint (the only resource a token is issued for). */
export const isAgentOAuthResource = (value: string) =>
  value.replace(/\/+$/, '') === getAgentOAuthResource().replace(/\/+$/, '');

/**
 * Where a sign-in result may be sent (the return address of an assistant).
 *
 * A stranger can register a program with any name, so the consent page names a known product
 * from its return address, never from the name the program gives itself. The one-time code goes
 * only to the return addresses of known products, or to a program on the person's own computer.
 * An entry is an exact address, or a prefix that ends with `*`. The server admin adds entries
 * with `NEXT_PRIVATE_ST_AGENT_OAUTH_REDIRECT_URIS` (separated by commas or spaces).
 *
 * Every hosted product is shared by all its users: anyone with an account there can start a
 * connection to this server. The list therefore does not stop a person from allowing a
 * connection that someone else started; the consent page warns about that and asks for a
 * fresh sign-in. Addresses that any outside organisation can create under its own id
 * (Microsoft Power Platform connectors, Google's relay) are not in the default list.
 */
export const DEFAULT_AGENT_OAUTH_REDIRECT_PATTERNS: readonly string[] = [
  // Claude (web, desktop, mobile).
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  // ChatGPT and Codex: the stable address, and the older form with a callback id.
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://chatgpt.com/connector/oauth/*',
  // The Gemini app goes through Google's relay (https://oauth-redirect.googleusercontent.com/r/<id>).
  // Any Google Cloud project can get such an address, so it is not here: the server admin adds
  // the exact address that Gemini shows.
  // Gemini Enterprise.
  'https://vertexaisearch.cloud.google.com/oauth-redirect',
  // Microsoft 365 Copilot. A Copilot Studio connector has its own address
  // (https://global.consent.azure-apim.net/redirect/<connector>): the server admin adds that one.
  'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect',
  // VS Code, Cursor, Perplexity, Mistral (Studio debugger).
  'https://vscode.dev/redirect',
  'https://insiders.vscode.dev/redirect',
  'https://www.cursor.com/agents/mcp/oauth/callback',
  'https://www.perplexity.ai/rest/connections/oauth_callback',
  'https://enterprise.perplexity.ai/rest/connections/oauth_callback',
  'https://console.mistral.ai/build/connectors/debugger/oauth-callback',
];

/**
 * A refresh token is replaced at each use for a program without a client secret (OAuth 2.1),
 * so that a copied one is noticed. It is kept, and only its time is extended, for a program
 * that proves itself with a client secret at each use. A stranger cannot choose the second
 * rule for a program without a secret, whatever return address it registers.
 */
export const shouldRotateRefreshToken = (client: { clientSecretHash: string | null }) => !client.clientSecretHash;

/**
 * The product behind a return address, for the consent page and the audit trail. A program
 * names itself at registration and can lie; its return address cannot, because the code goes
 * only there. Null for a program on the person's own computer and for addresses the server
 * admin added: those show the name the program gave.
 */
const PRODUCT_BY_HOST: Record<string, string> = {
  'claude.ai': 'Claude',
  'claude.com': 'Claude',
  'chatgpt.com': 'ChatGPT',
  'vertexaisearch.cloud.google.com': 'Gemini Enterprise',
  'teams.microsoft.com': 'Microsoft 365 Copilot',
  'vscode.dev': 'VS Code',
  'insiders.vscode.dev': 'VS Code',
  'www.cursor.com': 'Cursor',
  'www.perplexity.ai': 'Perplexity',
  'enterprise.perplexity.ai': 'Perplexity',
  'console.mistral.ai': 'Mistral',
};

export const getRedirectProductName = (uri: string): string | null => {
  if (isLoopbackRedirectUri(uri) || !isAllowedRedirectUri(uri, DEFAULT_AGENT_OAUTH_REDIRECT_PATTERNS)) {
    return null;
  }

  try {
    return PRODUCT_BY_HOST[new URL(uri).hostname] ?? null;
  } catch {
    return null;
  }
};

/**
 * A program-given name for an email. A program can name itself anything, and a mail program
 * turns addresses and phone numbers into links, so the name is shown only when it is plain
 * words: letters, digits, spaces and a few marks, with fewer than seven digits. Any other
 * name becomes "A program".
 */
export const nameWithoutLinks = (name: string): string => {
  const plain = name.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const digits = plain.replace(/\P{N}/gu, '').length;

  return /^[\p{L}\p{N} _'"()-]{1,60}$/u.test(plain) && digits < 7 ? plain : 'A program';
};

/** What follows a prefix entry: plain path segments. No query, no encoding, no dot segments. */
const PREFIX_REST = /^[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/;

const isPlainPathRest = (rest: string) =>
  PREFIX_REST.test(rest) && !rest.split('/').some((segment) => segment === '.' || segment === '..');

const FORBIDDEN_SCHEMES = new Set(['http:', 'javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:']);

const parseUrl = (value: string): URL | null => {
  if (value.length > AGENT_OAUTH_MAX_URI_LENGTH || /[\s\\]/.test(value)) {
    return null;
  }

  try {
    return new URL(value);
  } catch {
    return null;
  }
};

/** A usable entry of the list: https (or an app's own scheme), and `*` only at the end of a path. */
export const isValidRedirectPattern = (pattern: string): boolean => {
  const isPrefix = pattern.endsWith('*');
  const base = isPrefix ? pattern.slice(0, -1) : pattern;

  // No second "*", and no query or fragment mark: a prefix stands for path segments only.
  if (base.includes('*') || (isPrefix && /[?#]/.test(base))) {
    return false;
  }

  const url = parseUrl(base);

  if (!url || FORBIDDEN_SCHEMES.has(url.protocol) || url.username || url.password || url.hash) {
    return false;
  }

  if (url.protocol === 'https:') {
    // A prefix must hold the whole host and at least the first "/" of the path, so that
    // "https://chatgpt.com*" can never match "https://chatgpt.com.evil.example".
    return !isPrefix || (base.startsWith(`${url.origin}/`) && !url.search);
  }

  // An app's own scheme (cursor://..., vscode://...): exact addresses only.
  return !isPrefix;
};

export const parseRedirectPatterns = (raw: string | undefined | null): string[] =>
  (raw ?? '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && isValidRedirectPattern(entry));

export const getAgentOAuthRedirectPatterns = (): string[] => [
  ...DEFAULT_AGENT_OAUTH_REDIRECT_PATTERNS,
  ...parseRedirectPatterns(env('NEXT_PRIVATE_ST_AGENT_OAUTH_REDIRECT_URIS')),
];

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** A program on the person's own computer: http on a loopback address, any port (RFC 8252). */
export const isLoopbackRedirectUri = (uri: string): boolean => {
  const url = parseUrl(uri);

  return (
    !!url && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password && !url.hash
  );
};

export const isAllowedRedirectUri = (uri: string, patterns: readonly string[] = getAgentOAuthRedirectPatterns()) => {
  if (isLoopbackRedirectUri(uri)) {
    return true;
  }

  const url = parseUrl(uri);

  if (!url || url.hash || url.username || url.password || FORBIDDEN_SCHEMES.has(url.protocol)) {
    return false;
  }

  // `href` is the address after the browser's own clean-up ("/a/../b" is "/b"), so a prefix
  // is compared with the address the browser will really open.
  return patterns.some((pattern) => {
    if (!isValidRedirectPattern(pattern)) {
      return false;
    }

    if (pattern.endsWith('*')) {
      const prefix = pattern.slice(0, -1);

      return (
        url.href.startsWith(new URL(prefix).href) && uri.startsWith(prefix) && isPlainPathRest(uri.slice(prefix.length))
      );
    }

    return url.href === new URL(pattern).href && uri === pattern;
  });
};

/**
 * True when the return address of a sign-in request is one the program registered. The
 * comparison is exact. For a program on the person's own computer the port may differ,
 * because such a program picks a free port each time (RFC 8252, section 7.3).
 */
export const isRegisteredRedirectUri = (presented: string, registered: readonly string[]): boolean => {
  if (registered.includes(presented)) {
    return true;
  }

  if (!isLoopbackRedirectUri(presented)) {
    return false;
  }

  const withoutPort = (value: string) => {
    const url = new URL(value);

    url.port = '';

    return url.href;
  };

  return registered.some((entry) => isLoopbackRedirectUri(entry) && withoutPort(entry) === withoutPort(presented));
};

/** What the consent page shows as the place the person is sent back to. */
export const describeRedirectUri = (uri: string): { kind: 'loopback' | 'site' | 'app'; host: string } => {
  if (isLoopbackRedirectUri(uri)) {
    return { kind: 'loopback', host: 'localhost' };
  }

  const url = new URL(uri);

  return url.protocol === 'https:' ? { kind: 'site', host: url.hostname } : { kind: 'app', host: url.protocol };
};

/** OAuth scope names are the agent permissions. `offline_access` is accepted and has no effect. */
export const AGENT_OAUTH_SCOPES_SUPPORTED = ['read', 'draft', 'remind', 'cancel', 'offline_access'] as const;

/**
 * The permissions a consent page starts with. `remind` and `cancel` are never ticked for the
 * person, whatever the program asked for: they are opt-in for each agent.
 */
export const getInitialConsentScopes = (scopeParam: string | null | undefined): AgentScope[] => {
  const requested = normalizeAgentScopes((scopeParam ?? '').split(/\s+/));
  const initial = requested.filter((scope) => DEFAULT_AGENT_SCOPES.includes(scope));

  return initial.length > 0 ? initial : [...DEFAULT_AGENT_SCOPES];
};

/** The permissions a member who does not manage the team may give to their own assistant. */
export const AGENT_OAUTH_MEMBER_SCOPES: readonly AgentScope[] = ['read', 'draft'];
