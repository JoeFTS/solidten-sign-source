/**
 * Solid Ten Sign (audit 2, A2-10): a field write by link token is made by the current holder
 * of that link, into a field that still belongs to the recipient read before the lock.
 *
 * A handover (reassign or sender email change) rotates the token and keeps the row NOT_SIGNED,
 * so a signing-status check alone cannot see it. Under the envelope lock (the lock the handover
 * takes) the acting recipient must still carry the token the request presented, and the field
 * must still belong to the same recipient.
 */
export type FieldWriteHolderCheck = {
  /** The acting recipient as read under the lock, or undefined when the row is gone. */
  actor: { token: string } | undefined;
  /** The link token the request presented. */
  presentedToken: string;
  /** The field as read under the lock, or null when it is gone. */
  field: { recipientId: number | null } | null;
  /** The field's recipient id read before the lock. */
  expectedFieldRecipientId: number;
};

export const isFieldWriteStillHeld = ({
  actor,
  presentedToken,
  field,
  expectedFieldRecipientId,
}: FieldWriteHolderCheck): boolean => {
  if (!actor || !presentedToken || actor.token !== presentedToken) {
    return false;
  }

  if (!field || field.recipientId !== expectedFieldRecipientId) {
    return false;
  }

  return true;
};
