/**
 * Solid Ten Sign (A2-37): the audit data for a resend that gives recipients a new signing
 * deadline. One entry per renewed recipient, with the old and the new deadline. Pure.
 */
export type TRenewedRecipient = {
  id: number;
  name: string;
  email: string;
  expiresAt: Date | null;
};

export const buildDeadlineRenewalAuditData = (recipient: TRenewedRecipient, expiresAt: Date, now: Date) => ({
  recipientId: recipient.id,
  recipientName: recipient.name,
  recipientEmail: recipient.email,
  previousExpiresAt: recipient.expiresAt ? recipient.expiresAt.toISOString() : null,
  expiresAt: expiresAt.toISOString(),
  wasExpired: recipient.expiresAt !== null && recipient.expiresAt.getTime() <= now.getTime(),
});
