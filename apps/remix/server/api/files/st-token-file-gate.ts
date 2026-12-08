import { getOptionalSessionUnlessHeld } from '@documenso/auth/server/lib/session/staff-two-factor-session';
import { getInPersonLockId } from '@documenso/lib/server-only/in-person/in-person-lock';
import { createRateLimitMiddleware } from '@documenso/lib/server-only/rate-limit/rate-limit-middleware';
import { getTokenRateLimitKey } from '@documenso/lib/server-only/rate-limit/token-rate-limit-key';
import { recipientTokenFileRateLimit } from '@documenso/lib/server-only/st-confidential-access/rate-limits';
import {
  logRecipientFileFetch,
  type RecipientFileFetch,
} from '@documenso/lib/server-only/st-confidential-access/recipient-download-audit';
import {
  getRecipientLinkState,
  isConfidentialEmailSettings,
  RECIPIENT_LINK_CODE_REQUIRED_MESSAGE,
  RECIPIENT_LINK_DELETED_MESSAGE,
  RECIPIENT_LINK_EXPIRED_MESSAGE,
} from '@documenso/lib/server-only/st-confidential-access/recipient-link-state';
import { prisma } from '@documenso/prisma';
import type { Context, MiddlewareHandler } from 'hono';

import type { HonoEnv } from '../../router';
import { resolveRecipientTokenParam } from './in-person-turn-token';

const RECIPIENT_DOWNLOAD_AUDIT_FAILED_MESSAGE =
  'The download could not be recorded, so it was not started. Try again in a moment.';

const TOKEN_PATH = /^\/api\/files\/token\/([^/]+)(\/.*)$/;

const readTokenParam = (c: Context) => {
  const match = TOKEN_PATH.exec(c.req.path);

  if (!match) {
    return null;
  }

  try {
    return { tokenParam: decodeURIComponent(match[1]), rest: match[2] };
  } catch {
    // A malformed escape is no token; the route answers it as an unknown link.
    return null;
  }
};

/** Which document file a token route serves, read from the rest of its path. Images and signer files are not documents. */
export const readDocumentFileRequest = (
  rest: string,
): Pick<RecipientFileFetch, 'envelopeItemId' | 'requested' | 'isDownload'> | null => {
  const download = /^\/envelopeItem\/([^/]+)\/download(?:\/(signed|original))?\/?$/.exec(rest);

  if (download) {
    return {
      envelopeItemId: download[1],
      requested: download[2] === 'original' ? 'original' : 'signed',
      isDownload: true,
    };
  }

  const inline = /^\/envelopeItem\/([^/]+)\/?$/.exec(rest);

  if (inline) {
    return { envelopeItemId: inline[1], requested: 'signed', isDownload: false };
  }

  const viewer = /^\/envelope\/[^/]+\/envelopeItem\/([^/]+)\/dataId\/[^/]+\/(initial|current)\/item\.pdf$/.exec(rest);

  if (viewer) {
    return {
      envelopeItemId: viewer[1],
      requested: viewer[2] === 'initial' ? 'original' : 'current',
      isDownload: false,
    };
  }

  return null;
};

/**
 * Solid Ten Sign: one rate limit for every file fetched with a recipient link, counted per link
 * with a per-IP backstop. Runs before the link is looked up.
 */
export const recipientTokenFileRateLimitMiddleware = createRateLimitMiddleware(recipientTokenFileRateLimit, {
  identifierFn: (c) => {
    const parsed = readTokenParam(c);

    return parsed ? getTokenRateLimitKey(parsed.tokenParam) : undefined;
  },
});

/**
 * Every token file response is `private, no-store`: a completed document can still be deleted or
 * made confidential, its link can expire, and the code's 30 minutes end, so neither a browser nor
 * a shared proxy may keep a copy that would open without the server's checks. (Upstream caches
 * completed files as public for a year.)
 */
const setNoStore = (c: Context<HonoEnv>) => {
  c.res = new Response(c.res.body, c.res);
  c.res.headers.set('Cache-Control', 'private, no-store');
};

/**
 * Solid Ten Sign: the recipient link checks for every `/api/files/token/*` route, in one place.
 * - The owner deleted the document: nothing, for any status (the routes' own checks still apply).
 * - A confidential document, completed: nothing after the link expired, and nothing without the
 *   emailed code's cookie (403, no bytes). Its download entry is written before any byte is sent,
 *   and the file is refused (503) when that entry cannot be written.
 * - A certificate QR token (`qr_`) never opens a confidential document.
 * Other document files are written to the audit log after the route served them.
 */
export const recipientTokenFileGateMiddleware: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const parsed = readTokenParam(c);

  if (!parsed) {
    return await next();
  }

  const token = await resolveRecipientTokenParam(c, parsed.tokenParam);

  if (token.startsWith('qr_')) {
    const shared = await prisma.envelope.findFirst({
      where: { qrToken: token },
      select: { documentMeta: { select: { emailSettings: true } } },
    });

    if (shared && isConfidentialEmailSettings(shared.documentMeta?.emailSettings)) {
      return c.json({ error: 'Not found' }, 404);
    }

    await next();
    setNoStore(c);

    return;
  }

  const cookieHeader = c.req.header('cookie');

  let linkState = await getRecipientLinkState({ token, cookieHeader });

  // Only a closed confidential copy can be opened by a sign-in (the owner's), so the session is
  // looked up for those alone, not for every page image of every signer.
  if (linkState.state === 'EXPIRED' || linkState.state === 'CODE_REQUIRED') {
    const { session, user } = await getOptionalSessionUnlessHeld(c);
    const isLocked = session ? Boolean(await getInPersonLockId(session)) : false;

    if (user && !isLocked) {
      linkState = await getRecipientLinkState({ token, userId: user.id, cookieHeader });
    }
  }

  const { state } = linkState;

  if (state === 'DELETED') {
    return c.json({ error: RECIPIENT_LINK_DELETED_MESSAGE, code: 'DOCUMENT_DELETED' }, 404);
  }

  if (state === 'EXPIRED') {
    return c.json({ error: RECIPIENT_LINK_EXPIRED_MESSAGE, code: 'LINK_EXPIRED' }, 403);
  }

  if (state === 'CODE_REQUIRED') {
    return c.json({ error: RECIPIENT_LINK_CODE_REQUIRED_MESSAGE, code: 'CONFIDENTIAL_CODE_REQUIRED' }, 403);
  }

  const file = readDocumentFileRequest(parsed.rest);
  const fileFetch = file ? { token, ...file, requestMetadata: c.get('context').requestMetadata } : null;
  const isConfidentialCopy = linkState.state === 'OPEN' && linkState.isConfidentialCopy;

  let preWrittenEntryId: string | null = null;

  if (fileFetch && isConfidentialCopy) {
    try {
      preWrittenEntryId = await logRecipientFileFetch(fileFetch);
    } catch (error) {
      c.get('logger').error({ msg: 'Recipient download audit failed; confidential file refused', error });

      return c.json({ error: RECIPIENT_DOWNLOAD_AUDIT_FAILED_MESSAGE, code: 'DOWNLOAD_AUDIT_FAILED' }, 503);
    }
  }

  await next();
  setNoStore(c);

  const isServed = c.res.status === 200 || c.res.status === 206;

  // The route refused the request after all (a wrong item or data id): nothing was downloaded.
  if (preWrittenEntryId && !isServed) {
    await prisma.documentAuditLog.deleteMany({ where: { id: preWrittenEntryId } }).catch((error) => {
      c.get('logger').error({ msg: 'Could not remove the download entry of a refused file', error });
    });
  }

  if (!fileFetch || isConfidentialCopy || !isServed) {
    return;
  }

  await logRecipientFileFetch(fileFetch).catch((error) => {
    c.get('logger').error({ msg: 'Recipient download audit failed', error });
  });
};
