import { getOptionalSessionUnlessHeld } from '@documenso/auth/server/lib/session/staff-two-factor-session';
import { getInPersonLockId } from '@documenso/lib/server-only/in-person/in-person-lock';
import type { createRateLimit } from '@documenso/lib/server-only/rate-limit/rate-limit';
import { getTokenRateLimitKey } from '@documenso/lib/server-only/rate-limit/token-rate-limit-key';
import {
  approveConfidentialLinkRequest,
  hasOpenConfidentialLinkRequest,
  requestNewConfidentialLink,
} from '@documenso/lib/server-only/st-confidential-access/confidential-link-request';
import { hashApprovalToken } from '@documenso/lib/server-only/st-confidential-access/confidential-link-request-rules';
import {
  confidentialLinkApproveRateLimit,
  confidentialLinkApproveViewRateLimit,
  confidentialLinkRequestRateLimit,
} from '@documenso/lib/server-only/st-confidential-access/rate-limits';
import { getIpAddress } from '@documenso/lib/universal/get-ip-address';
import { canSendMailToRecipient } from '@documenso/lib/utils/recipient-mail';
import { prisma } from '@documenso/prisma';
import { redirect } from 'react-router';
import { getOptionalLoaderContext } from 'server/utils/get-loader-session';
import { isWebappOrigin } from 'server/utils/is-webapp-origin';

export type ConfidentialLinkRequestActionData =
  | { status: 'REQUESTED' }
  | { status: 'ALREADY_REQUESTED' }
  | { status: 'RATE_LIMITED' }
  | { status: 'REFUSED' };

export type ConfidentialLinkApproveActionData =
  | { status: 'SENT'; maskedRecipientEmail: string }
  | { status: 'INVALID' }
  | { status: 'RATE_LIMITED' }
  | { status: 'REFUSED'; message: string };

/**
 * React Router actions are not behind the Hono CSRF middleware (it covers /api/* only), and the
 * single-fetch variant of the path (`.data`) would slip past a path mount anyway: same rule here.
 */
const assertSameOrigin = (request: Request) => {
  if (!isWebappOrigin(request.headers.get('origin'))) {
    throw new Response('Forbidden', { status: 403 });
  }
};

const isLimited = async (request: Request, limiter: ReturnType<typeof createRateLimit>, identifier: string) => {
  let ip = 'unknown';

  try {
    ip = getIpAddress(request);
  } catch {
    // An unknown address shares one bucket.
  }

  const result = await limiter.check({ ip, identifier });

  return result.isLimited;
};

const getApproveTokenKey = (token: string) => `approve:${hashApprovalToken(token).slice(0, 32)}`;

/** The approval page's GET: refused with 429 when one address opens too many. */
export const assertApprovePageNotLimited = async ({ request, token }: { request: Request; token: string }) => {
  if (await isLimited(request, confidentialLinkApproveViewRateLimit, getApproveTokenKey(token))) {
    throw new Response('Too many requests. Wait an hour and try again.', { status: 429 });
  }
};

/** The expired page: whether to offer "Request a new link", or say one is already waiting. */
export const getExpiredLinkRequestState = async (recipientId: number) => {
  const recipient = await prisma.recipient.findUniqueOrThrow({
    where: { id: recipientId },
    select: { email: true, unverifiedEmailAt: true },
  });

  return {
    canRequest: canSendMailToRecipient(recipient),
    hasOpenRequest: await hasOpenConfidentialLinkRequest(recipientId),
  };
};

export const handleConfidentialLinkRequestAction = async ({
  request,
  token,
}: {
  request: Request;
  token: string;
}): Promise<ConfidentialLinkRequestActionData> => {
  assertSameOrigin(request);

  if (await isLimited(request, confidentialLinkRequestRateLimit, getTokenRateLimitKey(token))) {
    return { status: 'RATE_LIMITED' };
  }

  const { session, user } = await getOptionalSessionUnlessHeld(request);
  const isLocked = session ? Boolean(await getInPersonLockId(session)) : false;

  const result = await requestNewConfidentialLink({
    token,
    userId: user && !isLocked ? user.id : undefined,
    cookieHeader: request.headers.get('cookie'),
    requestMetadata: getOptionalLoaderContext().requestMetadata,
  });

  // Not expired (any more, or not this kind of link): the page itself says what the link is now.
  if (result.status === 'NOT_EXPIRED') {
    throw redirect(`/sign/${encodeURIComponent(token)}/access`);
  }

  if (result.status === 'NOT_MAILABLE') {
    return { status: 'REFUSED' };
  }

  return result;
};

export const handleConfidentialLinkApproveAction = async ({
  request,
  token,
}: {
  request: Request;
  token: string;
}): Promise<ConfidentialLinkApproveActionData> => {
  assertSameOrigin(request);

  if (await isLimited(request, confidentialLinkApproveRateLimit, getApproveTokenKey(token))) {
    return { status: 'RATE_LIMITED' };
  }

  return await approveConfidentialLinkRequest({
    token,
    requestMetadata: getOptionalLoaderContext().requestMetadata,
  });
};
