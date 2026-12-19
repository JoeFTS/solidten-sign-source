import { describe, expect, it } from 'vitest';

import {
  AGENT_CLIENT_GROUPS,
  AGENT_TOKEN_PLACEHOLDER,
  formatAgentMcpUrl,
  getAgentClientRecipes,
} from './agent-clients';

const URL = 'https://sign.example.com/api/mcp';
// Built at run time so a secret scanner does not read it as a real token.
const TOKEN = ['agt', 'A'.repeat(43)].join('_');

const SIGN_IN_ONLY = ['chatgpt', 'gemini-app', 'gemini-enterprise', 'm365-copilot'];

describe('agent client recipes', () => {
  const recipes = getAgentClientRecipes({ url: URL, token: TOKEN });

  it('has a unique id, a name and a known group for each program', () => {
    expect(new Set(recipes.map((recipe) => recipe.id)).size).toBe(recipes.length);

    for (const recipe of recipes) {
      expect(recipe.name.length, recipe.id).toBeGreaterThan(0);
      expect(Object.keys(AGENT_CLIENT_GROUPS), recipe.id).toContain(recipe.group);
    }
  });

  it('covers the programs people ask for', () => {
    const ids = recipes.map((recipe) => recipe.id);

    for (const id of [
      'claude-code',
      'claude-apps',
      'cursor',
      'vscode',
      'codex',
      'hermes',
      'openclaw',
      'grok',
      'muse',
      'other',
    ]) {
      expect(ids).toContain(id);
    }
  });

  it('gives each program that can connect its steps, the address and the token', () => {
    for (const recipe of recipes.filter((item) => !item.needsBrowserSignIn && !item.usesBrowserSignIn)) {
      const text = recipe.snippets.map((snippet) => snippet.code).join('\n');

      expect(recipe.steps.length, recipe.id).toBeGreaterThan(0);
      expect(text, recipe.id).toContain(URL);
      expect(text, recipe.id).toContain(TOKEN);
    }
  });

  it('gives a program that needs a browser sign-in no steps and a reason, when the sign-in is off', () => {
    const blocked = recipes.filter((item) => item.needsBrowserSignIn);

    expect(blocked.map((item) => item.id).sort()).toEqual(SIGN_IN_ONLY);

    for (const recipe of blocked) {
      expect(recipe.steps).toEqual([]);
      expect(recipe.snippets).toEqual([]);
      expect(recipe.note).toContain('browser sign-in');
    }
  });

  it('gives those programs steps and the address, and no token, when the sign-in is on', () => {
    const withSignIn = getAgentClientRecipes({ url: URL, token: TOKEN, signIn: true });

    expect(withSignIn.filter((item) => item.needsBrowserSignIn)).toEqual([]);
    expect(
      withSignIn
        .filter((item) => item.usesBrowserSignIn)
        .map((item) => item.id)
        .sort(),
    ).toEqual(SIGN_IN_ONLY);

    for (const recipe of withSignIn.filter((item) => item.usesBrowserSignIn)) {
      const text = recipe.snippets.map((snippet) => snippet.code).join('\n');

      expect(recipe.steps.length, recipe.id).toBeGreaterThan(0);
      expect(text, recipe.id).toContain(URL);
      expect(JSON.stringify(recipe), recipe.id).not.toContain('agt_');
    }

    // Every other program reads the same with the sign-in on or off.
    const rest = (list: typeof recipes) => list.filter((item) => !SIGN_IN_ONLY.includes(item.id));

    expect(rest(withSignIn)).toEqual(rest(recipes));
  });

  it('writes JSON snippets that parse', () => {
    for (const recipe of recipes) {
      for (const snippet of recipe.snippets.filter((item) => item.json)) {
        expect(() => JSON.parse(snippet.code), `${recipe.id}: ${snippet.label}`).not.toThrow();
      }
    }
  });

  it('never puts the token in an address', () => {
    for (const recipe of recipes) {
      for (const snippet of recipe.snippets) {
        expect(snippet.code, `${recipe.id}: ${snippet.label}`).not.toMatch(/https?:\/\/[^\s"']*agt_/);
      }
    }
  });

  it('shows a placeholder when no token is given, and no real-looking token', () => {
    const text = JSON.stringify(getAgentClientRecipes({ url: URL }));

    expect(text).toContain(AGENT_TOKEN_PLACEHOLDER);
    expect(text).not.toMatch(/agt_[A-Za-z0-9_-]{30,}/);
  });

  it('sends the right transport name to the programs that default to an older one', () => {
    const find = (id: string) =>
      recipes
        .find((recipe) => recipe.id === id)
        ?.snippets.map((s) => s.code)
        .join('\n') ?? '';

    expect(find('openclaw')).toContain('"transport":"streamable-http"');
    expect(find('cline')).toContain('"type": "streamableHttp"');
    expect(find('opencode')).toContain('"type": "remote"');
    expect(find('vscode')).toContain('"type": "http"');
    expect(find('codex')).toContain('bearer_token_env_var');
  });

  it('builds the endpoint address from the web address', () => {
    expect(formatAgentMcpUrl('https://sign.example.com')).toBe(URL);
    expect(formatAgentMcpUrl('https://sign.example.com/')).toBe(URL);
  });
});
