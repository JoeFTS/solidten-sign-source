import { DocumentStatus, EnvelopeType } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { readAgentAuditInfo } from '../../universal/agent-audit-context';
import { createDocumentAuditLogData } from '../../utils/document-audit-logs';
import { runAsAgent } from './agent-context';
import { assertAgentMayEditEnvelope, assertEnvelopeIsOutForSignature } from './agent-guards';
import {
  generateAgentTokenSecret,
  hashAgentToken,
  readAgentApiKeyHeader,
  readAgentBearerToken,
} from './agent-token-secret';

describe('agent token secret', () => {
  it('has the agent prefix and 256 random bits', () => {
    const { token, tokenHash, tokenPrefix } = generateAgentTokenSecret();

    expect(token).toMatch(/^agt_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token.slice(4), 'base64url')).toHaveLength(32);
    expect(tokenPrefix).toBe(token.slice(0, 8));
    // SHA-512, hex. The token itself is not stored.
    expect(tokenHash).toMatch(/^[0-9a-f]{128}$/);
    expect(tokenHash).toBe(hashAgentToken(token));
    expect(tokenHash).not.toContain(token.slice(4));
  });

  it('never makes the same token twice', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => generateAgentTokenSecret().token));

    expect(tokens.size).toBe(200);
  });

  it('reads only "Bearer agt_..." from the header', () => {
    const { token } = generateAgentTokenSecret();

    expect(readAgentBearerToken(`Bearer ${token}`)).toBe(token);
    expect(readAgentBearerToken(token)).toBeNull();
    expect(readAgentBearerToken(`bearer ${token}`)).toBeNull();
    // A team API token (full rights) is not an agent token.
    expect(readAgentBearerToken(`Bearer ${['api', 'abcdefghijklmnop1234'].join('_')}`)).toBeNull();
    expect(readAgentBearerToken('Bearer agt_short')).toBeNull();
    expect(readAgentBearerToken(`Bearer ${token} extra`)).toBeNull();
    expect(readAgentBearerToken('')).toBeNull();
    expect(readAgentBearerToken(null)).toBeNull();
    expect(readAgentBearerToken(undefined)).toBeNull();
  });

  it('reads an agent token, and only an agent token, from X-Api-Key', () => {
    const { token } = generateAgentTokenSecret();

    expect(readAgentApiKeyHeader(token)).toBe(token);
    expect(readAgentApiKeyHeader(`Bearer ${token}`)).toBe(token);
    expect(readAgentApiKeyHeader(` ${token} `)).toBe(token);
    expect(readAgentApiKeyHeader(['api', 'abcdefghijklmnop1234'].join('_'))).toBeNull();
    expect(readAgentApiKeyHeader(`${token} extra`)).toBeNull();
    expect(readAgentApiKeyHeader(`Basic ${token}`)).toBeNull();
    expect(readAgentApiKeyHeader('')).toBeNull();
    expect(readAgentApiKeyHeader(undefined)).toBeNull();
  });
});

describe('agent draft guard', () => {
  const draft = {
    type: EnvelopeType.DOCUMENT,
    status: DocumentStatus.DRAFT,
    internalVersion: 2,
    signatureLevel: 'SES',
  };

  it('lets an agent change a version-2 draft document', () => {
    expect(() => assertAgentMayEditEnvelope(draft)).not.toThrow();
  });

  it.each(
    Object.values(DocumentStatus).filter((status) => status !== DocumentStatus.DRAFT),
  )('refuses a %s document', (status) => {
    expect(() => assertAgentMayEditEnvelope({ ...draft, status })).toThrow(/only while it is a DRAFT/);
  });

  it('refuses a template, a version-1 envelope and a qualified-signature envelope', () => {
    expect(() => assertAgentMayEditEnvelope({ ...draft, type: EnvelopeType.TEMPLATE })).toThrow();
    expect(() => assertAgentMayEditEnvelope({ ...draft, internalVersion: 1 })).toThrow();
    expect(() => assertAgentMayEditEnvelope({ ...draft, signatureLevel: 'AES' })).toThrow();
    expect(() => assertAgentMayEditEnvelope({ ...draft, signatureLevel: 'QES' })).toThrow();
  });

  it('reminder and cancel apply only to a PENDING document', () => {
    expect(() =>
      assertEnvelopeIsOutForSignature({ type: EnvelopeType.DOCUMENT, status: DocumentStatus.PENDING }),
    ).not.toThrow();

    for (const status of Object.values(DocumentStatus).filter((value) => value !== DocumentStatus.PENDING)) {
      expect(() => assertEnvelopeIsOutForSignature({ type: EnvelopeType.DOCUMENT, status }), status).toThrow();
    }

    expect(() =>
      assertEnvelopeIsOutForSignature({ type: EnvelopeType.TEMPLATE, status: DocumentStatus.PENDING }),
    ).toThrow();
  });
});

describe('agent audit attribution', () => {
  const row = () =>
    createDocumentAuditLogData({
      envelopeId: 'envelope_1',
      type: 'DOCUMENT_TITLE_UPDATED',
      data: { from: 'a', to: 'b' },
      user: { id: 7, email: 'owner@example.com', name: 'Owner' },
    });

  it('a row written outside an agent request has no agent', () => {
    expect(readAgentAuditInfo()).toBeNull();
    expect(row()).not.toHaveProperty('agentTokenId');
    expect(row()).not.toHaveProperty('agentName');
  });

  it('a row written inside an agent request names the agent, its token and the person', async () => {
    const written = await runAsAgent({ agentTokenId: 42, agentName: 'Contract bot' }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));

      return row();
    });

    expect(written).toMatchObject({
      agentTokenId: 42,
      agentName: 'Contract bot',
      userId: 7,
      email: 'owner@example.com',
    });
  });

  it('two agent requests at the same time do not mix', async () => {
    const [first, second] = await Promise.all([
      runAsAgent({ agentTokenId: 1, agentName: 'One' }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));

        return row();
      }),
      runAsAgent({ agentTokenId: 2, agentName: 'Two' }, async () => row()),
    ]);

    expect(first.agentName).toBe('One');
    expect(second.agentName).toBe('Two');
    expect(readAgentAuditInfo()).toBeNull();
  });
});
