import { getOptionalSessionUnlessHeld } from '@documenso/auth/server/lib/session/staff-two-factor-session';
import { getInPersonLockId } from '@documenso/lib/server-only/in-person/in-person-lock';
import {
  getRecipientLinkState,
  RECIPIENT_LINK_DELETED_MESSAGE,
  RECIPIENT_LINK_EXPIRED_MESSAGE,
} from '@documenso/lib/server-only/st-confidential-access/recipient-link-state';
import { redirect } from 'react-router';

const getClosedState = async ({ request, token }: { request: Request; token: string }) => {
  const { session, user } = await getOptionalSessionUnlessHeld(request);

  // A sign-in handed to signers in person is not the owner looking at their own document.
  const isLocked = session ? Boolean(await getInPersonLockId(session)) : false;

  const { state } = await getRecipientLinkState({
    token,
    userId: user && !isLocked ? user.id : undefined,
    cookieHeader: request.headers.get('cookie'),
  });

  return state === 'DELETED' || state === 'EXPIRED' || state === 'CODE_REQUIRED' ? state : null;
};

/**
 * Solid Ten Sign: the first step of every recipient page loader. A deleted document, an expired
 * confidential link or a confidential copy that still needs the emailed code goes to
 * `/sign/<token>/access`, before anything about the document is loaded.
 */
export const redirectIfRecipientLinkClosed = async (options: { request: Request; token: string }) => {
  if (await getClosedState(options)) {
    throw redirect(`/sign/${encodeURIComponent(options.token)}/access`);
  }
};

/**
 * The embed version: an embed never leaves its frame for the code page (a cross-site frame cannot
 * keep the access cookie, so the code would be asked for again and again). It answers with the
 * reason instead.
 */
export const throwIfEmbedRecipientLinkClosed = async (options: { request: Request; token: string }) => {
  const state = await getClosedState(options);

  if (state === 'DELETED') {
    throw new Response(RECIPIENT_LINK_DELETED_MESSAGE, { status: 404 });
  }

  if (state === 'EXPIRED') {
    throw new Response(RECIPIENT_LINK_EXPIRED_MESSAGE, { status: 403 });
  }

  if (state === 'CODE_REQUIRED') {
    throw new Response('This document is confidential. Open the link from your email to see it.', { status: 403 });
  }
};

/** For pages that show several documents (embedded multisign): leave the closed ones out. */
export const isRecipientLinkClosed = async (options: { request: Request; token: string }) =>
  Boolean(await getClosedState(options));
