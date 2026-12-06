import { DocumentStatus, ReadStatus, SigningStatus } from '@prisma/client';

/**
 * Solid Ten Sign: "opened" means the signing page ran in a browser and a person acted on it.
 *
 * `scroll` is left out on purpose: the browser marks a scroll event trusted even when page
 * script scrolled (an auto-scroll to the first field, a headless browser calling scrollTo), so
 * it proves nothing. Every way a person scrolls starts with one of these events instead
 * (wheel, touch, keys, a drag on the scrollbar).
 */
export const OPENED_SIGNAL_EVENTS = ['pointermove', 'pointerdown', 'touchstart', 'wheel', 'keydown'] as const;

export type OpenedSignalEvent = {
  type: string;
  isTrusted: boolean;
  movementX?: number;
  movementY?: number;
};

/**
 * Whether one DOM event counts as a person acting on a visible page.
 *
 * A pointermove without movement is the browser refreshing hover state after a layout change
 * under a still cursor (Chrome dispatches these as trusted events), not a person.
 */
export const isHumanOpenSignal = (event: OpenedSignalEvent, visibilityState: string) => {
  if (!event.isTrusted || visibilityState !== 'visible') {
    return false;
  }

  if (!OPENED_SIGNAL_EVENTS.some((type) => type === event.type)) {
    return false;
  }

  if (event.type === 'pointermove') {
    return (event.movementX ?? 0) !== 0 || (event.movementY ?? 0) !== 0;
  }

  return true;
};

// The last wait outlasts a one-minute rate-limit window.
export const OPENED_REPORT_RETRY_DELAYS_MS = [2000, 10_000, 65_000] as const;

export type OpenedRefusal =
  | 'ALREADY_OPENED'
  | 'ENVELOPE_NOT_PENDING'
  | 'SENDER_DISABLED'
  | 'ENVELOPE_DELETED'
  | 'RECIPIENT_ACTIONED'
  | 'RECIPIENT_EXPIRED'
  | 'NOT_RECIPIENTS_TURN'
  | 'ACCESS_NOT_SATISFIED';

export type OpenedEligibilityInput = {
  readStatus: ReadStatus;
  signingStatus: SigningStatus;
  envelopeStatus: DocumentStatus;
  isEnvelopeDeleted: boolean;
  isSenderDisabled: boolean;
  isExpired: boolean;
  isRecipientsTurn: boolean;
  isAccessSatisfied: boolean;
};

/**
 * Why a link-token call may not record "opened", or null when it may. The rules are the signing
 * page's: the page shows the document only to a recipient whose access rule is met, who has not
 * signed, declined or expired, whose turn it is, on a document still out for signing.
 *
 * The access check comes first so a refused caller learns nothing else about the document.
 */
export const getOpenedRefusal = (input: OpenedEligibilityInput): OpenedRefusal | null => {
  if (!input.isAccessSatisfied) {
    return 'ACCESS_NOT_SATISFIED';
  }

  if (input.readStatus === ReadStatus.OPENED) {
    return 'ALREADY_OPENED';
  }

  if (input.isEnvelopeDeleted) {
    return 'ENVELOPE_DELETED';
  }

  if (input.envelopeStatus !== DocumentStatus.PENDING) {
    return 'ENVELOPE_NOT_PENDING';
  }

  if (input.isSenderDisabled) {
    return 'SENDER_DISABLED';
  }

  if (input.signingStatus !== SigningStatus.NOT_SIGNED) {
    return 'RECIPIENT_ACTIONED';
  }

  if (input.isExpired) {
    return 'RECIPIENT_EXPIRED';
  }

  if (!input.isRecipientsTurn) {
    return 'NOT_RECIPIENTS_TURN';
  }

  return null;
};

/**
 * Whether a failed report is worth sending again: no answer at all (the network dropped), a
 * server that could not take it (5xx), or a rate limit (others behind the same address). Any
 * other refusal (4xx) will not change.
 */
export const isRetryableOpenReportError = (error: unknown) => {
  if (typeof error !== 'object' || error === null) {
    return true;
  }

  const data = 'data' in error ? error.data : undefined;
  const httpStatus = typeof data === 'object' && data !== null && 'httpStatus' in data ? data.httpStatus : undefined;

  return typeof httpStatus !== 'number' || httpStatus >= 500 || httpStatus === 429;
};

/**
 * The event heading of the audit-log PDF and table: the raw type, except for a DOCUMENT_VIEWED
 * row written with NEXT_PRIVATE_ST_OPENED_BY_SIGNER on, which proves only a link request.
 */
export const getAuditLogTypeHeading = (auditLog: { type: string; data: unknown }) => {
  const isLinkRequestOnly =
    auditLog.type === 'DOCUMENT_VIEWED' &&
    typeof auditLog.data === 'object' &&
    auditLog.data !== null &&
    'linkRequestOnly' in auditLog.data &&
    auditLog.data.linkRequestOnly === true;

  return isLinkRequestOnly ? 'SIGNING LINK REQUESTED' : auditLog.type.replace(/_/g, ' ');
};
