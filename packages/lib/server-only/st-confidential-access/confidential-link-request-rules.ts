import { createHash, randomBytes } from 'node:crypto';

export const CONFIDENTIAL_LINK_REQUEST_VALID_DAYS = 7;

/**
 * After an approval, the new link is on its way for a minute or two (the resend job has not yet
 * written EMAIL_SENT, so the link still reads as expired). A request approved this recently still
 * counts as asked, so the recipient cannot send the approver a second request in that gap.
 */
export const CONFIDENTIAL_LINK_APPROVAL_SETTLE_MS = 10 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 32 random bytes, base64url: 43 characters. */
const APPROVAL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const generateApprovalToken = () => randomBytes(32).toString('base64url');

export const isApprovalTokenFormat = (token: string) => APPROVAL_TOKEN_PATTERN.test(token);

/**
 * Unkeyed on purpose: the token is 256 random bits, so its hash cannot be reversed by trying
 * values, and a lookup needs no secret. The prefix keeps it apart from every other stored hash.
 */
export const hashApprovalToken = (token: string) =>
  createHash('sha256').update(`st-conf-link-request|v1|${token}`).digest('hex');

export const getConfidentialLinkRequestExpiry = (createdAt: Date) =>
  new Date(createdAt.getTime() + CONFIDENTIAL_LINK_REQUEST_VALID_DAYS * DAY_MS);

/** Open: nobody approved it yet and its 7 days are not over. */
export const isConfidentialLinkRequestOpen = (
  request: { approvedAt: Date | null; expiresAt: Date },
  now: Date = new Date(),
) => request.approvedAt === null && request.expiresAt.getTime() > now.getTime();

/** Pending for the recipient: open, or approved so recently that the new link may still be on its way. */
export const isConfidentialLinkRequestPending = (
  request: { approvedAt: Date | null; expiresAt: Date },
  now: Date = new Date(),
) =>
  isConfidentialLinkRequestOpen(request, now) ||
  (request.approvedAt !== null && request.approvedAt.getTime() > now.getTime() - CONFIDENTIAL_LINK_APPROVAL_SETTLE_MS);

export type ConfidentialLinkApprover = { id: number; email: string; name: string | null };

/**
 * Who is asked to approve: the sender while they can still act for the document (account enabled
 * and still on the team); otherwise every enabled team admin. With nobody else, the sender row is
 * still written, so the recipient's page answers the same; its email is never sent.
 */
export const pickConfidentialLinkApprovers = ({
  sender,
  isSenderActive,
  teamAdmins,
}: {
  sender: ConfidentialLinkApprover;
  isSenderActive: boolean;
  teamAdmins: ConfidentialLinkApprover[];
}): { notified: 'SENDER' | 'TEAM_ADMINS'; approvers: ConfidentialLinkApprover[] } => {
  if (isSenderActive || teamAdmins.length === 0) {
    return { notified: 'SENDER', approvers: [sender] };
  }

  const unique = new Map(teamAdmins.map((admin) => [admin.id, admin]));

  return { notified: 'TEAM_ADMINS', approvers: [...unique.values()] };
};
