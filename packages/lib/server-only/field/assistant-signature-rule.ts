import { isSignatureFieldType } from '@documenso/prisma/guards/is-signature-field';
import { type FieldType, RecipientRole } from '@prisma/client';

/**
 * Solid Ten Sign (audit 2, A2-28): an assistant fills in other signers' fields but never signs
 * for them. The rule named only SIGNATURE, so the legacy route let an assistant token sign a
 * later signer's FREE_SIGNATURE field. Every signature field type counts.
 */
export const isAssistantSigningForAnother = ({
  actor,
  field,
}: {
  actor: { id: number; role: RecipientRole };
  field: { type: FieldType; recipientId: number | null };
}) => actor.role === RecipientRole.ASSISTANT && field.recipientId !== actor.id && isSignatureFieldType(field.type);
