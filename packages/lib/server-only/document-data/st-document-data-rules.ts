import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Solid Ten Sign (A2-5, A2-7): the pure rules for naming a stored PDF by id.
 * See `st-document-data-binding.ts`.
 */

export const UPLOAD_ID_PREFIX = 'stu';

export const UPLOAD_ID_RANDOM_BYTES = 12;
const UPLOAD_ID_MAC_LENGTH = 32;

const macFor = (userId: number, nonce: string, secret: string) =>
  createHmac('sha256', secret)
    .update(`solidten-upload:${userId}:${nonce}`, 'utf8')
    .digest('hex')
    .slice(0, UPLOAD_ID_MAC_LENGTH);

/** Pure: the id for a new upload of `userId`. `nonce` is lowercase hex. */
export const mintBoundUploadId = (userId: number, secret: string, nonce: string) =>
  `${UPLOAD_ID_PREFIX}${nonce}${macFor(userId, nonce, secret)}`;

/** Pure: true only when `id` was minted for `userId` with `secret`. */
export const isUploadIdBoundToUser = (id: string, userId: number, secret: string) => {
  const nonceLength = UPLOAD_ID_RANDOM_BYTES * 2;

  if (id.length !== UPLOAD_ID_PREFIX.length + nonceLength + UPLOAD_ID_MAC_LENGTH) {
    return false;
  }

  if (!id.startsWith(UPLOAD_ID_PREFIX)) {
    return false;
  }

  const nonce = id.slice(UPLOAD_ID_PREFIX.length, UPLOAD_ID_PREFIX.length + nonceLength);
  const mac = id.slice(UPLOAD_ID_PREFIX.length + nonceLength);

  if (!/^[0-9a-f]+$/.test(nonce) || !/^[0-9a-f]+$/.test(mac)) {
    return false;
  }

  const expected = Buffer.from(macFor(userId, nonce, secret), 'utf8');
  const given = Buffer.from(mac, 'utf8');

  return expected.length === given.length && timingSafeEqual(expected, given);
};

export type DocumentDataUseMode = 'link' | 'copy';

export type DocumentDataUseFacts = {
  exists: boolean;
  /** The row is the current file of an envelope item. */
  linked: boolean;
  /** The row is a kept copy of an earlier version of an envelope. */
  detached: boolean;
  /** The id was minted by the upload route for this caller. */
  boundToCaller: boolean;
  /** The caller may read the envelope the row is linked to (only meaningful when linked). */
  linkedEnvelopeReadable: boolean;
};

/** Pure: the rule. */
export const mayUseDocumentData = (mode: DocumentDataUseMode, facts: DocumentDataUseFacts) => {
  if (!facts.exists) {
    return false;
  }

  if (facts.linked) {
    // A row of an envelope is never linked a second time; it may be copied by a reader.
    return mode === 'copy' && facts.linkedEnvelopeReadable;
  }

  if (facts.detached) {
    return false;
  }

  return facts.boundToCaller;
};
