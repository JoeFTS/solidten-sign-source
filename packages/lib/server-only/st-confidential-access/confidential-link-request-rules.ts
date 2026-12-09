import { createHash, randomBytes } from 'node:crypto';

export const CONFIDENTIAL_LINK_REQUEST_VALID_DAYS = 7;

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
