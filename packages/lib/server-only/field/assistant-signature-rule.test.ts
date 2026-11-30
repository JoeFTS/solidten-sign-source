import { FieldType, RecipientRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { isAssistantSigningForAnother } from './assistant-signature-rule';

const assistant = { id: 1, role: RecipientRole.ASSISTANT };

describe('isAssistantSigningForAnother (A2-28)', () => {
  it("refuses an assistant on another signer's SIGNATURE and FREE_SIGNATURE field", () => {
    expect(
      isAssistantSigningForAnother({ actor: assistant, field: { type: FieldType.SIGNATURE, recipientId: 2 } }),
    ).toBe(true);
    expect(
      isAssistantSigningForAnother({ actor: assistant, field: { type: FieldType.FREE_SIGNATURE, recipientId: 2 } }),
    ).toBe(true);
  });

  it('lets an assistant fill other field types, and sign their own', () => {
    expect(isAssistantSigningForAnother({ actor: assistant, field: { type: FieldType.TEXT, recipientId: 2 } })).toBe(
      false,
    );
    expect(
      isAssistantSigningForAnother({ actor: assistant, field: { type: FieldType.SIGNATURE, recipientId: 1 } }),
    ).toBe(false);
  });

  it('does not apply to a signer', () => {
    expect(
      isAssistantSigningForAnother({
        actor: { id: 1, role: RecipientRole.SIGNER },
        field: { type: FieldType.FREE_SIGNATURE, recipientId: 1 },
      }),
    ).toBe(false);
  });
});
