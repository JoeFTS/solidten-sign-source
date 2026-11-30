/**
 * Solid Ten Sign (audit 2, A2-19): a recipient row can be handed to another person (reassign,
 * sender or admin email change, phone handover). The row keeps its id, so the certificate's
 * "Sent" and "Viewed" lookups by recipient id found the previous person's events and printed
 * them under the new signer's name.
 *
 * Keep only the per-recipient events made after that recipient's last handover, so every row
 * on the certificate describes the person who holds the request now.
 */
type RecipientEvent = { createdAt: Date; data: unknown };

const readRecipientId = (data: unknown) => {
  const value = typeof data === 'object' && data !== null ? (data as { recipientId?: unknown }).recipientId : undefined;

  return typeof value === 'number' ? value : undefined;
};

type HandoverEvent = { createdAt: Date; data: { recipientId: number } };

export const getLastHandoverAtByRecipient = (handovers: HandoverEvent[]) => {
  const lastAt = new Map<number, number>();

  for (const handover of handovers) {
    const at = handover.createdAt.getTime();
    const previous = lastAt.get(handover.data.recipientId);

    if (previous === undefined || at > previous) {
      lastAt.set(handover.data.recipientId, at);
    }
  }

  return lastAt;
};

export const keepCurrentHolderEvents = <T extends RecipientEvent>(events: T[], lastHandoverAt: Map<number, number>) =>
  events.filter((event) => {
    const recipientId = readRecipientId(event.data);

    if (recipientId === undefined) {
      return true;
    }

    const handoverAt = lastHandoverAt.get(recipientId);

    return handoverAt === undefined || event.createdAt.getTime() > handoverAt;
  });
