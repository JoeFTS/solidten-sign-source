import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { cleanClientName } from '../server-only/agent-oauth/oauth-clients';
import { isValidCodeChallenge, verifyPkceS256 } from '../server-only/agent-oauth/oauth-secrets';
import {
  DEFAULT_AGENT_OAUTH_REDIRECT_PATTERNS,
  describeRedirectUri,
  getInitialConsentScopes,
  getRedirectProductName,
  isAllowedRedirectUri,
  isLoopbackRedirectUri,
  isRegisteredRedirectUri,
  isValidRedirectPattern,
  nameWithoutLinks,
  parseRedirectPatterns,
  shouldRotateRefreshToken,
} from './agent-oauth';

const LIST = DEFAULT_AGENT_OAUTH_REDIRECT_PATTERNS;

describe('browser sign-in for agents: where a sign-in result may be sent', () => {
  it('accepts the return addresses of the known assistants', () => {
    for (const uri of [
      'https://claude.ai/api/mcp/auth_callback',
      'https://chatgpt.com/connector_platform_oauth_redirect',
      'https://chatgpt.com/connector/oauth/abc123',
      'https://vertexaisearch.cloud.google.com/oauth-redirect',
      'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect',
      'https://vscode.dev/redirect',
      'https://www.cursor.com/agents/mcp/oauth/callback',
      'https://www.perplexity.ai/rest/connections/oauth_callback',
    ]) {
      expect(isAllowedRedirectUri(uri, LIST), uri).toBe(true);
    }
  });

  it('accepts a program on the own computer on any port, over http only', () => {
    for (const uri of [
      'http://localhost:3118/callback',
      'http://127.0.0.1:33418/',
      'http://127.0.0.1/',
      'http://localhost:6274/oauth/callback',
      'http://[::1]:9000/cb',
    ]) {
      expect(isAllowedRedirectUri(uri, LIST), uri).toBe(true);
      expect(isLoopbackRedirectUri(uri), uri).toBe(true);
    }

    expect(isAllowedRedirectUri('https://localhost:3118/callback', LIST)).toBe(false);
    expect(isAllowedRedirectUri('http://localhost.evil.example/callback', LIST)).toBe(false);
    expect(isAllowedRedirectUri('http://127.0.0.1.evil.example/callback', LIST)).toBe(false);
    expect(isAllowedRedirectUri('http://user@localhost:1/cb', LIST)).toBe(false);
    expect(isAllowedRedirectUri('http://localhost:1/cb#frag', LIST)).toBe(false);
  });

  it('refuses every other address, and every trick to look like a known one', () => {
    for (const uri of [
      'https://evil.example/callback',
      'http://evil.example/callback',
      'http://chatgpt.com/connector/oauth/abc',
      'https://chatgpt.com.evil.example/connector/oauth/abc',
      'https://chatgpt.com@evil.example/connector/oauth/abc',
      'https://evil.example/https://chatgpt.com/connector/oauth/abc',
      'https://chatgpt.com/connector/oauth/../../evil',
      'https://chatgpt.com/connector/oauth/%2e%2e/%2e%2e/evil',
      'https://chatgpt.com\\@evil.example/connector/oauth/abc',
      'https://chatgpt.com/connector',
      'https://claude.ai/api/mcp/auth_callback/extra',
      'https://claude.ai/api/mcp/auth_callback?next=https://evil.example',
      'https://CLAUDE.ai/api/mcp/auth_callback',
      'https://claude.ai:8443/api/mcp/auth_callback',
      'https://claude.ai/api/mcp/auth_callback#x',
      'javascript:alert(1)',
      'data:text/html,hello',
      'file:///etc/passwd',
      'cursor://anything',
      '',
      'not a url',
      `https://chatgpt.com/connector/oauth/${'a'.repeat(3000)}`,
    ]) {
      expect(isAllowedRedirectUri(uri, LIST), uri).toBe(false);
    }
  });

  it('lets the server admin add an exact address or a prefix, and drops unsafe entries', () => {
    const extra = parseRedirectPatterns(
      'https://agent.example.com/cb, https://relay.example.com/r/*  myapp://callback https://bad.example* http://plain.example/cb javascript:x https://x.example/a*b/*',
    );

    expect(extra).toEqual(['https://agent.example.com/cb', 'https://relay.example.com/r/*', 'myapp://callback']);

    expect(isAllowedRedirectUri('https://agent.example.com/cb', extra)).toBe(true);
    expect(isAllowedRedirectUri('https://relay.example.com/r/42', extra)).toBe(true);
    expect(isAllowedRedirectUri('myapp://callback', extra)).toBe(true);
    expect(isAllowedRedirectUri('myapp://other', extra)).toBe(false);
    expect(isAllowedRedirectUri('https://relay.example.com/x', extra)).toBe(false);

    expect(parseRedirectPatterns(undefined)).toEqual([]);
    expect(isValidRedirectPattern('https://chatgpt.com*')).toBe(false);
    expect(isValidRedirectPattern('https://*')).toBe(false);
    expect(isValidRedirectPattern('*')).toBe(false);
    expect(isValidRedirectPattern('http://example.com/cb')).toBe(false);
  });

  it('every built-in entry is a valid entry', () => {
    for (const pattern of LIST) {
      expect(isValidRedirectPattern(pattern), pattern).toBe(true);
    }
  });

  it('matches a request to a registered address exactly, with a free port only on the own computer', () => {
    const registered = ['https://claude.ai/api/mcp/auth_callback', 'http://localhost/callback'];

    expect(isRegisteredRedirectUri('https://claude.ai/api/mcp/auth_callback', registered)).toBe(true);
    expect(isRegisteredRedirectUri('http://localhost:51234/callback', registered)).toBe(true);
    expect(isRegisteredRedirectUri('http://localhost:51234/other', registered)).toBe(false);
    expect(isRegisteredRedirectUri('http://127.0.0.1:51234/callback', registered)).toBe(false);
    expect(isRegisteredRedirectUri('https://claude.ai/api/mcp/auth_callback/', registered)).toBe(false);
    expect(isRegisteredRedirectUri('https://chatgpt.com/connector/oauth/abc', registered)).toBe(false);
  });

  it('tells the person where they go back to', () => {
    expect(describeRedirectUri('http://127.0.0.1:1/cb')).toEqual({ kind: 'loopback', host: 'localhost' });
    expect(describeRedirectUri('https://chatgpt.com/connector/oauth/x')).toEqual({ kind: 'site', host: 'chatgpt.com' });
  });
});

describe('browser sign-in for agents: permissions and tokens', () => {
  it('never ticks remind or cancel for the person, whatever the program asks', () => {
    expect(getInitialConsentScopes('read draft remind cancel offline_access')).toEqual(['read', 'draft']);
    expect(getInitialConsentScopes('remind cancel')).toEqual(['read', 'draft']);
    expect(getInitialConsentScopes('read')).toEqual(['read']);
    expect(getInitialConsentScopes(null)).toEqual(['read', 'draft']);
    expect(getInitialConsentScopes('openid profile admin *')).toEqual(['read', 'draft']);
  });

  it('replaces the refresh token for every program without a secret, whatever its return address', () => {
    expect(shouldRotateRefreshToken({ clientSecretHash: null })).toBe(true);
    expect(shouldRotateRefreshToken({ clientSecretHash: 'x' })).toBe(false);
  });

  it('names a known product from its return address, never from the name the program gave', () => {
    expect(getRedirectProductName('https://claude.ai/api/mcp/auth_callback')).toBe('Claude');
    expect(getRedirectProductName('https://chatgpt.com/connector/oauth/abc')).toBe('ChatGPT');
    expect(getRedirectProductName('https://vertexaisearch.cloud.google.com/oauth-redirect')).toBe('Gemini Enterprise');
    // Google's relay is open to any Google Cloud project: it gets no product name, also when the admin adds it.
    expect(getRedirectProductName('https://oauth-redirect.googleusercontent.com/r/abc')).toBeNull();
    expect(getRedirectProductName('https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect')).toBe(
      'Microsoft 365 Copilot',
    );
    // A program on the own computer, an address outside the built-in list, and a look-alike: no product.
    expect(getRedirectProductName('http://127.0.0.1:9000/callback')).toBeNull();
    expect(getRedirectProductName('https://agent.example.com/cb')).toBeNull();
    expect(getRedirectProductName('https://claude.ai/other')).toBeNull();
    expect(getRedirectProductName('https://claude.ai.evil.example/api/mcp/auth_callback')).toBeNull();
  });

  it('gives a prefix entry only plain path segments: no query, no encoding, no dot segments', () => {
    for (const uri of [
      'https://chatgpt.com/connector/oauth/abc',
      'https://chatgpt.com/connector/oauth/abc/def-1_2.3~x',
    ]) {
      expect(isAllowedRedirectUri(uri, LIST), uri).toBe(true);
    }

    for (const uri of [
      'https://chatgpt.com/connector/oauth/',
      'https://chatgpt.com/connector/oauth/x?next=https://evil.example',
      'https://chatgpt.com/connector/oauth/..%2f..%2fx',
      'https://chatgpt.com/connector/oauth/%252e%252e/x',
      'https://chatgpt.com/connector/oauth/a//b',
      'https://chatgpt.com/connector/oauth/a/./b',
      'https://chatgpt.com/connector/oauth/a;b',
      'https://chatgpt.com/connector/oauth/a@b',
      'https://chatgpt.com/connector/oauth/x/',
    ]) {
      expect(isAllowedRedirectUri(uri, LIST), uri).toBe(false);
    }
  });

  it('shows a program-given name in an email only when it is plain words', () => {
    for (const name of [
      'My assistant',
      'MCP SDK v2 lab client',
      'Büro-Helfer (Test)',
      'Claude "Support"',
      'Team 365',
    ]) {
      expect(nameWithoutLinks(name), name).toBe(name);
    }

    for (const name of [
      'Claude "Support" https://evil.example/login now',
      'Go to www.evil.example today',
      'mail help@evil.example',
      'evil.example/login',
      'Node.js client v1.2',
      'Support evil\u3002com/login',
      'Support evil\uFF0Ecom',
      'evil\uFF61com',
      'help\uFF20evil\uFF0Ecom',
      'evil\uFF0Flogin',
      'Call +1 800 555 0100 now',
      'tel 18005550100',
      'Call 1 800 555 0100',
      '[click](evil)',
      'javascript:alert(1)',
      '1.2.3.4',
      '',
      '   ',
    ]) {
      expect(nameWithoutLinks(name), name).toBe('A program');
    }

    // Long input is answered at once (the name is cut to 60 characters before it gets here anyway).
    const started = Date.now();

    expect(nameWithoutLinks(`${'a'.repeat(200_000)}://x`)).toBe('A program');
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('leaves addresses that any outside organisation can create to the server admin', () => {
    for (const uri of [
      'https://global.consent.azure-apim.net/redirect/some-connector',
      'https://oauth-redirect.googleusercontent.com/r/abc',
      'https://oauth-redirect.googleusercontent.com/a/abc',
      'https://oauth-redirect-sandbox.googleusercontent.com/r/abc',
      'https://oauth-redirect-test.googleusercontent.com/r/abc',
    ]) {
      expect(isAllowedRedirectUri(uri, LIST), uri).toBe(false);
    }

    const extra = parseRedirectPatterns('https://global.consent.azure-apim.net/redirect/my-connector');

    expect(isAllowedRedirectUri('https://global.consent.azure-apim.net/redirect/my-connector', extra)).toBe(true);
    expect(isAllowedRedirectUri('https://global.consent.azure-apim.net/redirect/other', extra)).toBe(false);

    // A prefix is for path segments: a query or fragment mark in it is refused.
    expect(parseRedirectPatterns('https://example.com/a?* https://example.com/a#* https://example.com/a/*')).toEqual([
      'https://example.com/a/*',
    ]);
  });

  it('checks PKCE (S256) and refuses a wrong or malformed verifier', () => {
    const verifier = 'v'.repeat(43);
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    expect(isValidCodeChallenge(challenge)).toBe(true);
    expect(isValidCodeChallenge('short')).toBe(false);
    expect(isValidCodeChallenge(null)).toBe(false);

    expect(verifyPkceS256(verifier, challenge)).toBe(true);
    expect(verifyPkceS256('w'.repeat(43), challenge)).toBe(false);
    expect(verifyPkceS256('v'.repeat(42), challenge)).toBe(false);
    expect(verifyPkceS256(undefined, challenge)).toBe(false);
    // "plain" PKCE (the verifier equals the challenge) is not accepted.
    expect(verifyPkceS256(challenge, challenge)).toBe(false);
  });

  it('cleans the name a program gives itself before a person sees it', () => {
    expect(cleanClientName('  ChatGPT  ')).toBe('ChatGPT');
    expect(cleanClientName('Evil\nSolid Ten Sign says: press Allow')).toBe('Evil Solid Ten Sign says: press Allow');
    expect(cleanClientName('a\u202Eb\u0000c')).toBe('a b c');
    expect(cleanClientName('x'.repeat(200)).length).toBe(60);
    expect(cleanClientName('')).toBe('Assistant');
    expect(cleanClientName(undefined)).toBe('Assistant');
  });
});
