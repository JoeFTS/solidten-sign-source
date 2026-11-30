import { EnvelopeType } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { getTemplateTokenAccessRule } from './st-template-token-access';

describe('A2-44: template tokens on the token file routes', () => {
  it('lets the placeholder of an enabled direct link through the direct-link rule', () => {
    expect(
      getTemplateTokenAccessRule({
        envelopeType: EnvelopeType.TEMPLATE,
        directLink: { enabled: true, directTemplateRecipientId: 5 },
        recipientId: 5,
      }),
    ).toBe('direct-link');
  });

  it('refuses the placeholder after the direct link is turned off', () => {
    expect(
      getTemplateTokenAccessRule({
        envelopeType: EnvelopeType.TEMPLATE,
        directLink: { enabled: false, directTemplateRecipientId: 5 },
        recipientId: 5,
      }),
    ).toBe('refuse');
  });

  it('refuses the placeholder after the direct link is deleted', () => {
    expect(getTemplateTokenAccessRule({ envelopeType: EnvelopeType.TEMPLATE, directLink: null, recipientId: 5 })).toBe(
      'refuse',
    );
  });

  it('refuses any other template recipient', () => {
    expect(
      getTemplateTokenAccessRule({
        envelopeType: EnvelopeType.TEMPLATE,
        directLink: { enabled: true, directTemplateRecipientId: 5 },
        recipientId: 6,
      }),
    ).toBe('refuse');
  });

  it('leaves document recipients to the normal access check', () => {
    expect(getTemplateTokenAccessRule({ envelopeType: EnvelopeType.DOCUMENT, directLink: null, recipientId: 6 })).toBe(
      'recipient',
    );
  });
});
