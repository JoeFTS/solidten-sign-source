import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { isPostQuantumTlsGroup } from './agent-mcp';
import { AGENT_SCOPES, DEFAULT_AGENT_SCOPES, normalizeAgentScopes } from './agent-token';
import { AGENT_TOOLS, getAllowedAgentTools, isAgentToolAllowed } from './agent-tools';

const names = (scopes: readonly string[]) =>
  getAllowedAgentTools(scopes)
    .map((tool) => tool.name)
    .sort();

const READ = ['download_signed', 'get_audit_trail', 'get_events', 'get_status', 'list_envelopes', 'list_templates'];
const DRAFT = ['draft_from_pdf', 'draft_from_template', 'request_send_approval', 'set_recipients_and_fields'];

describe('agent tools: what a token may do', () => {
  it('a new token has read and draft only', () => {
    expect([...DEFAULT_AGENT_SCOPES]).toEqual(['read', 'draft']);
    expect(names(DEFAULT_AGENT_SCOPES)).toEqual([...READ, ...DRAFT].sort());
  });

  it('a default token cannot remind and cannot cancel', () => {
    expect(isAgentToolAllowed('send_reminder', DEFAULT_AGENT_SCOPES)).toBe(false);
    expect(isAgentToolAllowed('cancel_envelope', DEFAULT_AGENT_SCOPES)).toBe(false);
  });

  it('each scope opens its own tools and no others', () => {
    expect(names(['read'])).toEqual(READ);
    expect(names(['draft'])).toEqual(DRAFT);
    expect(names(['remind'])).toEqual(['send_reminder']);
    expect(names(['cancel'])).toEqual(['cancel_envelope']);
    expect(names([])).toEqual([]);
  });

  it('every tool is tested against every set of scopes', () => {
    const scopeSets = Array.from({ length: 2 ** AGENT_SCOPES.length }, (_, mask) =>
      AGENT_SCOPES.filter((_, index) => mask & (1 << index)),
    );

    for (const scopes of scopeSets) {
      for (const tool of AGENT_TOOLS) {
        expect(isAgentToolAllowed(tool.name, scopes), `${tool.name} with [${scopes.join(',')}]`).toBe(
          (scopes as readonly string[]).includes(tool.scope),
        );
      }
    }
  });

  it('an unknown tool or an unknown scope opens nothing', () => {
    expect(isAgentToolAllowed('send_document', [...AGENT_SCOPES])).toBe(false);
    expect(isAgentToolAllowed('sign_document', [...AGENT_SCOPES])).toBe(false);
    expect(names(['admin', 'send', '*'])).toEqual([]);
    expect(normalizeAgentScopes(['send', 'draft', 'read', 'draft', 7, null])).toEqual(['read', 'draft']);
  });

  it('no tool sends a document for signature and no tool signs, with any scopes', () => {
    for (const tool of AGENT_TOOLS) {
      expect(tool.name).not.toMatch(/^(send(?!_reminder)|distribute|sign|complete|approve)/);
    }

    expect(AGENT_TOOLS.map((tool) => tool.name).sort()).toEqual(
      [...READ, ...DRAFT, 'send_reminder', 'cancel_envelope'].sort(),
    );
  });

  it('every tool has a title and all four annotations', () => {
    for (const tool of AGENT_TOOLS) {
      expect(tool.title.length).toBeGreaterThan(3);
      expect(Object.keys(tool.annotations).sort()).toEqual([
        'destructiveHint',
        'idempotentHint',
        'openWorldHint',
        'readOnlyHint',
      ]);
    }
  });

  it('read tools are marked read-only; cancel is marked destructive', () => {
    for (const tool of AGENT_TOOLS) {
      expect(tool.annotations.readOnlyHint, tool.name).toBe(tool.scope === 'read');

      if (tool.annotations.readOnlyHint) {
        expect(tool.annotations.destructiveHint, tool.name).toBe(false);
      }
    }

    expect(AGENT_TOOLS.find((tool) => tool.name === 'cancel_envelope')?.annotations.destructiveHint).toBe(true);
  });
});

describe('agent endpoint: the code cannot reach a send or sign function', () => {
  const folder = join(__dirname, '../../../apps/remix/server/api/mcp');
  const files = readdirSync(folder).filter((file) => file.endsWith('.ts'));

  // Modules that send a document for signature, sign a field or complete a document.
  const forbidden =
    /from '[^']*\/(send-document|send-pending-email|complete-document-with-token|sign-field-with-token|sign-envelope-field|distribute-envelope|redistribute-envelope|seal-document|create-document-from-direct-template|reject-document-with-token|update-envelope|delete-document|delete-envelope)[^']*'/;

  it('reads every file of the module', () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
  });

  it.each(files)('%s imports no send, sign, complete or delete function', (file) => {
    expect(readFileSync(join(folder, file), 'utf8')).not.toMatch(forbidden);
  });

  it('only the opt-in tools file imports the reminder and cancel functions', () => {
    for (const file of files) {
      const source = readFileSync(join(folder, file), 'utf8');
      const usesOptIn = /from '[^']*\/(resend-document|cancel-document)'/.test(source);

      expect(usesOptIn, file).toBe(file === 'tools-optin.ts');
    }
  });

  it('no file reads a cookie or a browser session', () => {
    for (const file of files) {
      expect(readFileSync(join(folder, file), 'utf8'), file).not.toMatch(/getSession|getOptionalSession|getCookie/);
    }
  });

  it('no output shape passes a signing token, typed field text or file bytes', () => {
    const shape = readFileSync(join(folder, 'shape.ts'), 'utf8').replace(/\/\*\*[\s\S]*?\*\//g, '');

    expect(shape).not.toMatch(
      /\.token\b|customText|rejectionReason|fieldMeta|documentData|\.\.\.recipient|\.\.\.field/,
    );
  });
});

describe('agent endpoint: post-quantum TLS check', () => {
  it('accepts ML-KEM groups, alone or hybrid', () => {
    for (const group of ['X25519MLKEM768', 'x25519mlkem768', 'SecP256r1MLKEM768', 'SecP384r1MLKEM1024', 'MLKEM768']) {
      expect(isPostQuantumTlsGroup(group), group).toBe(true);
    }
  });

  it('refuses classical groups, an empty value and a padded value', () => {
    for (const group of [
      'X25519',
      'prime256v1',
      'secp384r1',
      'ffdhe2048',
      '',
      null,
      undefined,
      'X25519, X25519MLKEM768',
    ]) {
      expect(isPostQuantumTlsGroup(group), String(group)).toBe(false);
    }
  });
});
