import { createHmac } from 'node:crypto';

import { prisma } from '@documenso/prisma';
import { DocumentStatus, TeamMemberRole } from '@prisma/client';

import { DOCUMENSO_ENCRYPTION_KEY } from '../../constants/crypto';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { jobs } from '../../jobs/client';
import { DOCUMENT_AUDIT_LOG_TYPE } from '../../types/document-audit-logs';
import { symmetricDecrypt, symmetricEncrypt } from '../../universal/crypto';
import type { RequestMetadata } from '../../universal/extract-request-metadata';
import { alphaid } from '../../universal/id';
import { createDocumentAuditLogData } from '../../utils/document-audit-logs';
import { canSendMailToRecipient } from '../../utils/recipient-mail';
import { isCompletedCopyEnabledForRecipient, resendCompletedCopy } from '../document/resend-completed-copy';
import { getResendCompletedCopyRefusal } from '../document/resend-completed-copy-rules';
import { getEmailContext } from '../email/get-email-context';
import { canOwnerReachTeam } from '../team/reassign-envelopes-after-access-loss';
import { maskEmailAddress } from './confidential-access-rules';
import {
  getOpenConfidentialLinkRequestWhere,
  getPendingConfidentialLinkRequestWhere,
} from './confidential-link-request-queries';
import {
  generateApprovalToken,
  getConfidentialLinkRequestExpiry,
  hashApprovalToken,
  isApprovalTokenFormat,
  pickConfidentialLinkApprovers,
} from './confidential-link-request-rules';
import { getConfidentialLinkExpiresAt, getRecipientLinkState } from './recipient-link-state';

export const CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_ID = 'send.st.confidential.link.request.email';

/**
 * The emailed approval token travels to the email job encrypted: the job table never holds a
 * working link, and the request table holds only its hash.
 */
const getTokenTransportKey = () => {
  if (!DOCUMENSO_ENCRYPTION_KEY) {
    throw new Error('Missing NEXT_PRIVATE_ENCRYPTION_KEY');
  }

  return createHmac('sha256', DOCUMENSO_ENCRYPTION_KEY).update('st-conf-link-request-transport|v1').digest('hex');
};

export const sealApprovalToken = (token: string) => symmetricEncrypt({ key: getTokenTransportKey(), data: token });

export const openApprovalToken = (sealed: string) =>
  Buffer.from(symmetricDecrypt({ key: getTokenTransportKey(), data: sealed })).toString('utf8');

const getTeamAdmins = async (teamId: number) => {
  const members = await prisma.organisationMember.findMany({
    where: {
      organisationGroupMembers: {
        some: { group: { teamGroups: { some: { teamId, teamRole: TeamMemberRole.ADMIN } } } },
      },
      user: { disabled: false },
    },
    select: { user: { select: { id: true, email: true, name: true } } },
    orderBy: { userId: 'asc' },
  });

  return members.map(({ user }) => user);
};

/**
 * Whether an approval could ever send this recipient a new link: the same document and recipient
 * rules as "Resend signed copy" (the document's signed-copy email setting, an address that can be
 * mailed), and the organisation's email not turned off (its owner turned off, or the
 * disableEmails claim). A turned-off sender is left out on purpose: the team admins are asked
 * then (decided 12/9), and the approval says why it waits.
 */
export const canConfidentialLinkRequestBeAnswered = async (recipientId: number) => {
  const recipient = await prisma.recipient.findUniqueOrThrow({
    where: { id: recipientId },
    select: {
      id: true,
      email: true,
      unverifiedEmailAt: true,
      envelope: { select: { id: true, status: true, teamId: true, documentMeta: true } },
    },
  });

  const { envelope } = recipient;

  if (!canSendMailToRecipient(recipient)) {
    return false;
  }

  const refusal = getResendCompletedCopyRefusal({
    status: envelope.status,
    recipient,
    isCopyEnabledForRecipient: await isCompletedCopyEnabledForRecipient({ envelope, recipientId: recipient.id }),
  });

  if (refusal) {
    return false;
  }

  const { emailsDisabled } = await getEmailContext({
    emailType: 'RECIPIENT',
    source: { type: 'team', teamId: envelope.teamId },
    meta: envelope.documentMeta,
  });

  return !emailsDisabled;
};

export type RequestNewConfidentialLinkResult =
  | { status: 'REQUESTED' }
  | { status: 'ALREADY_REQUESTED' }
  | { status: 'NOT_EXPIRED' }
  | { status: 'CANNOT_SEND' };

/**
 * Solid Ten Sign: the recipient of an expired confidential link asks the sender for a new one.
 *
 * Refused unless the link is EXPIRED and an approval could ever send the new link
 * (canConfidentialLinkRequestBeAnswered). One pending request per recipient: a second ask while
 * one is open, or just approved, answers ALREADY_REQUESTED. The answer never says whether the
 * email to the sender went out (the email job sends it, and closes a row it cannot send).
 */
export const requestNewConfidentialLink = async ({
  token,
  userId,
  cookieHeader,
  requestMetadata,
}: {
  token: string;
  userId?: number;
  cookieHeader?: string | null;
  requestMetadata: RequestMetadata;
}): Promise<RequestNewConfidentialLinkResult> => {
  const linkState = await getRecipientLinkState({ token, userId, cookieHeader });

  if (linkState.state !== 'EXPIRED') {
    return { status: 'NOT_EXPIRED' };
  }

  const recipient = await prisma.recipient.findUniqueOrThrow({
    where: { id: linkState.recipientId },
    select: {
      id: true,
      name: true,
      email: true,
      envelopeId: true,
      envelope: {
        select: {
          teamId: true,
          completedAt: true,
          user: { select: { id: true, email: true, name: true, disabled: true } },
        },
      },
    },
  });

  if (!(await canConfidentialLinkRequestBeAnswered(recipient.id))) {
    return { status: 'CANNOT_SEND' };
  }

  const { envelope } = recipient;
  const sender = envelope.user;

  const isSenderActive = !sender.disabled && (await canOwnerReachTeam({ userId: sender.id, teamId: envelope.teamId }));

  const { notified, approvers } = pickConfidentialLinkApprovers({
    sender,
    isSenderActive,
    teamAdmins: isSenderActive ? [] : await getTeamAdmins(envelope.teamId),
  });

  const linkExpiredAt = await getConfidentialLinkExpiresAt({
    envelopeId: recipient.envelopeId,
    recipientId: recipient.id,
    completedAt: envelope.completedAt,
  });

  const now = new Date();
  const expiresAt = getConfidentialLinkRequestExpiry(now);
  const requestGroupId = alphaid();
  const rows = approvers.map((approver) => ({ approver, token: generateApprovalToken() }));

  const created = await prisma.$transaction(async (tx) => {
    // One request at a time per recipient: parallel clicks wait here, then see the open request.
    await tx.$queryRaw`SELECT "id" FROM "Recipient" WHERE "id" = ${recipient.id} FOR UPDATE`;

    const pending = await tx.confidentialLinkRequest.count({
      where: getPendingConfidentialLinkRequestWhere(recipient.id, now),
    });

    if (pending > 0) {
      return null;
    }

    const requestRows = await Promise.all(
      rows.map(async (row) =>
        tx.confidentialLinkRequest.create({
          data: {
            requestGroupId,
            recipientId: recipient.id,
            envelopeId: recipient.envelopeId,
            approverUserId: row.approver.id,
            approvalTokenHash: hashApprovalToken(row.token),
            createdAt: now,
            expiresAt,
          },
          select: { id: true },
        }),
      ),
    );

    const auditEntry = await tx.documentAuditLog.create({
      select: { id: true },
      data: createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.CONFIDENTIAL_LINK_REQUESTED,
        envelopeId: recipient.envelopeId,
        user: { email: recipient.email, name: recipient.name },
        requestMetadata,
        data: {
          recipientId: recipient.id,
          recipientName: recipient.name,
          recipientEmail: recipient.email,
          linkExpiredAt: linkExpiredAt?.toISOString() ?? null,
          requestExpiresAt: expiresAt.toISOString(),
          notified,
        },
      }),
    });

    return {
      auditEntryId: auditEntry.id,
      rows: requestRows.map((requestRow, index) => ({ id: requestRow.id, token: rows[index].token })),
    };
  });

  if (!created) {
    return { status: 'ALREADY_REQUESTED' };
  }

  try {
    for (const row of created.rows) {
      await jobs.triggerJob({
        id: `conf-link-request:${row.id}`,
        name: CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_ID,
        payload: { requestId: row.id, sealedToken: sealApprovalToken(row.token) },
      });
    }
  } catch (error) {
    // No email will go out for this request: let the recipient ask again rather than wait 7 days,
    // and keep the audit log free of a request that never reached anyone.
    await prisma.$transaction([
      prisma.confidentialLinkRequest.deleteMany({ where: { requestGroupId } }),
      prisma.documentAuditLog.deleteMany({ where: { id: created.auditEntryId } }),
    ]);

    throw error;
  }

  return { status: 'REQUESTED' };
};

/** Whether the recipient behind this link has a request waiting for the sender (the owner's badge). */
export const hasOpenConfidentialLinkRequest = async (recipientId: number) =>
  (await prisma.confidentialLinkRequest.count({ where: getOpenConfidentialLinkRequestWhere(recipientId) })) > 0;

/** Whether the recipient already asked: a request is open, or was approved minutes ago (the expired page). */
export const hasPendingConfidentialLinkRequest = async (recipientId: number) =>
  (await prisma.confidentialLinkRequest.count({ where: getPendingConfidentialLinkRequestWhere(recipientId) })) > 0;

const findOpenRequestByToken = async (token: string) => {
  if (!isApprovalTokenFormat(token)) {
    return null;
  }

  const request = await prisma.confidentialLinkRequest.findFirst({
    where: { approvalTokenHash: hashApprovalToken(token), approvedAt: null, expiresAt: { gt: new Date() } },
    select: {
      id: true,
      requestGroupId: true,
      createdAt: true,
      expiresAt: true,
      approverUserId: true,
      recipient: {
        select: {
          id: true,
          name: true,
          email: true,
          token: true,
          envelope: {
            select: {
              id: true,
              title: true,
              teamId: true,
              status: true,
              deletedAt: true,
              user: { select: { disabled: true } },
            },
          },
        },
      },
    },
  });

  if (!request || request.recipient.envelope.deletedAt) {
    return null;
  }

  // Another approver of the same request already said yes.
  const approvedSibling = await prisma.confidentialLinkRequest.count({
    where: { requestGroupId: request.requestGroupId, approvedAt: { not: null } },
  });

  return approvedSibling > 0 ? null : request;
};

const isRecipientLinkWorking = async (recipientToken: string) => {
  const { state } = await getRecipientLinkState({ token: recipientToken });

  return state === 'OPEN' || state === 'CODE_REQUIRED';
};

/** Ends every open row of the request without an approval. Returns how many rows it ended. */
const closeRequestGroup = async (requestGroupId: string) => {
  const now = new Date();

  const closed = await prisma.confidentialLinkRequest.updateMany({
    where: { requestGroupId, approvedAt: null, expiresAt: { gt: now } },
    data: { expiresAt: now },
  });

  return closed.count;
};

/**
 * A token whose request was closed without an approval within its 7 days (most often by the
 * owner's manual resend) while the recipient's link works again: the approver is told the link
 * already works, not "no longer valid". Only the approver holds the token, so this tells no one
 * else anything. Reads only.
 */
export const isConfidentialLinkRequestAnsweredByWorkingLink = async (token: string) => {
  if (!isApprovalTokenFormat(token)) {
    return false;
  }

  const request = await prisma.confidentialLinkRequest.findUnique({
    where: { approvalTokenHash: hashApprovalToken(token) },
    select: {
      requestGroupId: true,
      createdAt: true,
      approvedAt: true,
      recipient: { select: { token: true, envelope: { select: { deletedAt: true } } } },
    },
  });

  if (
    !request ||
    request.approvedAt !== null ||
    request.recipient.envelope.deletedAt ||
    getConfidentialLinkRequestExpiry(request.createdAt).getTime() <= Date.now()
  ) {
    return false;
  }

  const approvedSibling = await prisma.confidentialLinkRequest.count({
    where: { requestGroupId: request.requestGroupId, approvedAt: { not: null } },
  });

  return approvedSibling === 0 && (await isRecipientLinkWorking(request.recipient.token));
};

export type ConfidentialLinkRequestView = {
  documentTitle: string;
  recipientName: string;
  maskedRecipientEmail: string;
  requestedAt: Date;
  isSenderDisabled: boolean;
  isDocumentCompleted: boolean;
};

/**
 * What the approval page shows. Reads only: a mail scanner opening the link changes nothing.
 * Unknown, used, expired, and deleted-document tokens all answer null.
 */
export const getConfidentialLinkRequestView = async (token: string): Promise<ConfidentialLinkRequestView | null> => {
  const request = await findOpenRequestByToken(token);

  if (!request) {
    return null;
  }

  const { recipient } = request;

  return {
    documentTitle: recipient.envelope.title,
    recipientName: recipient.name,
    maskedRecipientEmail: maskEmailAddress(recipient.email),
    requestedAt: request.createdAt,
    isSenderDisabled: recipient.envelope.user.disabled,
    isDocumentCompleted: recipient.envelope.status === DocumentStatus.COMPLETED,
  };
};

export type ApproveConfidentialLinkRequestResult =
  | { status: 'SENT'; maskedRecipientEmail: string }
  | { status: 'LINK_WORKS' }
  | { status: 'INVALID' }
  | { status: 'REFUSED'; message: string };

/**
 * The approver pressed "Send new link". One conditional update claims the request, so a second
 * press, a second approver of the same request, or a parallel POST gets INVALID. The new link is
 * the normal "Resend signed copy" (as the approver), which renews the link's days when its email
 * goes out. When that resend is refused, the claim is given back and the reason shown.
 *
 * When the recipient's link works again (the owner resent the copy by hand, or turned the option
 * off), nothing is sent: the request is closed without an approval (expiresAt = now, no APPROVED
 * audit entry, since nobody approved a send) and the answer is LINK_WORKS.
 */
export const approveConfidentialLinkRequest = async ({
  token,
  requestMetadata,
}: {
  token: string;
  requestMetadata: RequestMetadata;
}): Promise<ApproveConfidentialLinkRequestResult> => {
  const request = await findOpenRequestByToken(token);

  if (!request) {
    return (await isConfidentialLinkRequestAnsweredByWorkingLink(token))
      ? { status: 'LINK_WORKS' }
      : { status: 'INVALID' };
  }

  const approver = await prisma.user.findUnique({
    where: { id: request.approverUserId },
    select: { id: true, email: true, name: true },
  });

  if (!approver) {
    return { status: 'INVALID' };
  }

  const { recipient } = request;
  if (await isRecipientLinkWorking(recipient.token)) {
    await closeRequestGroup(request.requestGroupId);

    return { status: 'LINK_WORKS' };
  }

  const claimedAt = new Date();

  const claimed = await prisma.$transaction(async (tx) => {
    // Locks every row of the request, so two approvers pressing at once are served in turn and
    // the second sees the first one's approval.
    await tx.$queryRaw`
      SELECT "id" FROM "ConfidentialLinkRequest" WHERE "requestGroupId" = ${request.requestGroupId} FOR UPDATE
    `;

    const count = await tx.$executeRaw`
      UPDATE "ConfidentialLinkRequest" AS r
      SET "approvedAt" = ${claimedAt}, "approvedByUserId" = r."approverUserId"
      WHERE r."id" = ${request.id}
        AND r."approvedAt" IS NULL
        AND r."expiresAt" > ${claimedAt}
        AND NOT EXISTS (
          SELECT 1 FROM "ConfidentialLinkRequest" AS g
          WHERE g."requestGroupId" = r."requestGroupId" AND g."approvedAt" IS NOT NULL
        )
    `;

    // The other admins' buttons of the same request stop counting as open (the badge, "already
    // asked"). A refusal below opens them again.
    if (count > 0) {
      await tx.confidentialLinkRequest.updateMany({
        // Open rows only: a row the email job already closed must stay closed if this claim is
        // given back below (the give-back reopens exactly the rows set to claimedAt here).
        where: {
          requestGroupId: request.requestGroupId,
          id: { not: request.id },
          approvedAt: null,
          expiresAt: { gt: claimedAt },
        },
        data: { expiresAt: claimedAt },
      });
    }

    return count;
  });

  if (claimed === 0) {
    return { status: 'INVALID' };
  }

  try {
    await resendCompletedCopy({
      envelopeId: recipient.envelope.id,
      recipientId: recipient.id,
      userId: approver.id,
      teamId: recipient.envelope.teamId,
      requestMetadata: {
        requestMetadata,
        source: 'app',
        auth: null,
        auditUser: { id: approver.id, email: approver.email, name: approver.name },
      },
    });
  } catch (err) {
    const error = AppError.parseError(err);

    // This approver can no longer act for the document: their button is closed, so once no
    // other button is open the recipient may ask again (and then the team admins are asked).
    const canApproverNeverSend =
      !recipient.envelope.user.disabled &&
      (error.code === AppErrorCode.NOT_FOUND ||
        error.code === AppErrorCode.UNAUTHORIZED ||
        error.code === 'ACCOUNT_DISABLED');

    await prisma.$transaction([
      prisma.confidentialLinkRequest.updateMany({
        where: { id: request.id, approvedAt: claimedAt },
        data: { approvedAt: null, approvedByUserId: null, ...(canApproverNeverSend ? { expiresAt: claimedAt } : {}) },
      }),
      prisma.confidentialLinkRequest.updateMany({
        where: {
          requestGroupId: request.requestGroupId,
          id: { not: request.id },
          approvedAt: null,
          expiresAt: claimedAt,
        },
        data: { expiresAt: request.expiresAt },
      }),
    ]);

    // A manual resend that reached the recipient while this claim was held skipped these rows:
    // the link works, so what was just given back must not stay open.
    if (await isRecipientLinkWorking(recipient.token)) {
      await closeRequestGroup(request.requestGroupId);
    }

    return {
      status: 'REFUSED',
      message: getRefusalMessage(error, recipient.envelope.user.disabled),
    };
  }

  await prisma.documentAuditLog.create({
    data: createDocumentAuditLogData({
      type: DOCUMENT_AUDIT_LOG_TYPE.CONFIDENTIAL_LINK_REQUEST_APPROVED,
      envelopeId: recipient.envelope.id,
      user: approver,
      requestMetadata,
      data: {
        recipientId: recipient.id,
        recipientName: recipient.name,
        recipientEmail: recipient.email,
        approvedVia: 'EMAIL_LINK',
      },
    }),
  });

  return { status: 'SENT', maskedRecipientEmail: maskEmailAddress(recipient.email) };
};

const getRefusalMessage = (error: AppError, isSenderDisabled: boolean) => {
  if (isSenderDisabled) {
    return "The sender's account is turned off, and Solid Ten Sign sends no emails for the documents of a turned-off account.";
  }

  if (error.code === AppErrorCode.NOT_FOUND || error.code === AppErrorCode.UNAUTHORIZED) {
    return 'You can no longer manage this document, so the new link cannot be sent.';
  }

  if (error.code === 'ACCOUNT_DISABLED') {
    return 'Your account is turned off, so the new link cannot be sent.';
  }

  return error.userMessage ?? 'The new link could not be sent. Try again later.';
};
