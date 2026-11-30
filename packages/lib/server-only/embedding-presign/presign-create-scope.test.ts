import { describe, expect, it } from 'vitest';

import { isPresignScopeAllowedToCreate } from './presign-create-scope';

describe('isPresignScopeAllowedToCreate (A2-29)', () => {
  it('allows a token without a scope', () => {
    expect(isPresignScopeAllowedToCreate(undefined)).toBe(true);
    expect(isPresignScopeAllowedToCreate(null)).toBe(true);
    expect(isPresignScopeAllowedToCreate('')).toBe(true);
  });

  it('refuses a token scoped to one envelope, in every scope form', () => {
    expect(isPresignScopeAllowedToCreate('envelopeId:envelope_abc')).toBe(false);
    expect(isPresignScopeAllowedToCreate('documentId:12')).toBe(false);
    expect(isPresignScopeAllowedToCreate('templateId:7')).toBe(false);
    expect(isPresignScopeAllowedToCreate(['envelopeId:x'])).toBe(false);
  });
});
