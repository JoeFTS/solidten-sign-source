import { describe, expect, it } from 'vitest';

import {
  type DocumentDataUseFacts,
  isUploadIdBoundToUser,
  mayUseDocumentData,
  mintBoundUploadId,
} from './st-document-data-rules';

const SECRET = 'test-secret';
const NONCE = '0123456789abcdef01234567';

const unlinkedUpload: DocumentDataUseFacts = {
  exists: true,
  linked: false,
  detached: false,
  boundToCaller: true,
  linkedEnvelopeReadable: false,
};

describe('A2-5 / A2-7: bound upload ids', () => {
  it('accepts the id for the user it was minted for', () => {
    const id = mintBoundUploadId(7, SECRET, NONCE);

    expect(isUploadIdBoundToUser(id, 7, SECRET)).toBe(true);
  });

  it('refuses the id for another user, another secret, or an edited id', () => {
    const id = mintBoundUploadId(7, SECRET, NONCE);

    expect(isUploadIdBoundToUser(id, 8, SECRET)).toBe(false);
    expect(isUploadIdBoundToUser(id, 7, 'other-secret')).toBe(false);
    expect(isUploadIdBoundToUser(`${id.slice(0, -1)}${id.endsWith('0') ? '1' : '0'}`, 7, SECRET)).toBe(false);
    expect(isUploadIdBoundToUser(id.replace(NONCE, 'f'.repeat(NONCE.length)), 7, SECRET)).toBe(false);
  });

  it('refuses a plain cuid (a row made by any other path, such as a deleted document)', () => {
    expect(isUploadIdBoundToUser('clx0abcdefghijklmnopqrstu', 7, SECRET)).toBe(false);
    expect(isUploadIdBoundToUser('', 7, SECRET)).toBe(false);
  });
});

describe('A2-5 / A2-7: who may use a stored PDF by id', () => {
  it('lets the uploader link or copy their own unattached upload', () => {
    expect(mayUseDocumentData('link', unlinkedUpload)).toBe(true);
    expect(mayUseDocumentData('copy', unlinkedUpload)).toBe(true);
  });

  it('refuses an unattached row that this caller did not upload (orphan of a deleted document)', () => {
    const orphan = { ...unlinkedUpload, boundToCaller: false };

    expect(mayUseDocumentData('link', orphan)).toBe(false);
    expect(mayUseDocumentData('copy', orphan)).toBe(false);
  });

  it('refuses a missing row and a kept copy of an old version', () => {
    expect(mayUseDocumentData('copy', { ...unlinkedUpload, exists: false })).toBe(false);
    expect(mayUseDocumentData('copy', { ...unlinkedUpload, detached: true })).toBe(false);
  });

  it("never links another envelope's file, and copies it only for a reader of that envelope", () => {
    const linked = { ...unlinkedUpload, linked: true, boundToCaller: false };

    expect(mayUseDocumentData('link', { ...linked, linkedEnvelopeReadable: true })).toBe(false);
    expect(mayUseDocumentData('copy', { ...linked, linkedEnvelopeReadable: false })).toBe(false);
    expect(mayUseDocumentData('copy', { ...linked, linkedEnvelopeReadable: true })).toBe(true);
  });
});
