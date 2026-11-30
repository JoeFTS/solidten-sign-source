import { describe, expect, it } from 'vitest';

import { buildHardDeleteRecord, pickDocumentDataToErase } from './st-hard-delete-rules';

describe('A2-24: the record a hard delete keeps', () => {
  it('holds no personal data except the deleting user id', () => {
    const record = buildHardDeleteRecord({ envelopeId: 'envelope_1', actorUserId: 42 });

    expect(record).toEqual({
      envelopeId: 'envelope_1',
      type: 'DOCUMENT_DELETED',
      data: { type: 'HARD' },
      userId: 42,
      name: null,
      email: null,
      ipAddress: null,
      userAgent: null,
    });
  });

  it('keeps no user id for a system delete', () => {
    expect(buildHardDeleteRecord({ envelopeId: 'envelope_1' }).userId).toBeNull();
  });
});

describe('A2-25: the stored PDF rows a hard delete erases', () => {
  it('erases current and earlier copies once each', () => {
    expect(pickDocumentDataToErase(['a', 'b', 'a', 'c'], [])).toEqual(['a', 'b', 'c']);
  });

  it('keeps a row another envelope item still points at', () => {
    expect(pickDocumentDataToErase(['a', 'b'], ['b'])).toEqual(['a']);
  });
});
