import { describe, expect, it } from 'vitest';

import { AppError } from '../../errors/app-error';
import {
  assertSignatureImageDecodes,
  checkSignatureImageDecodes,
  loadStoredSignatureImage,
} from './assert-signature-image';

const ONE_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// The header of a 1x1 PNG with the image data cut off: passes a header check, fails a decode.
const TRUNCATED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAAAA';

const pngHeader = (width: number, height: number) => {
  const bytes = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);

  return `data:image/png;base64,${bytes.toString('base64')}`;
};

describe('A2-2 / A2-41: a signature image is decoded once at signing, safely at the seal', () => {
  it('accepts a real PNG', async () => {
    expect(await checkSignatureImageDecodes(ONE_PIXEL_PNG)).toEqual({ ok: true });
    expect(loadStoredSignatureImage(ONE_PIXEL_PNG)?.width).toBe(1);
  });

  it('refuses at signing an image with a valid header that does not decode (verifier check-03)', async () => {
    expect((await checkSignatureImageDecodes(TRUNCATED_PNG)).ok).toBe(false);
    await expect(assertSignatureImageDecodes(TRUNCATED_PNG, 'The "Signature" field')).rejects.toThrow(AppError);
  });

  it('does not decode a stored image whose header asks for huge pixels, and does not throw', () => {
    expect(loadStoredSignatureImage(pngHeader(30000, 30000))).toBeNull();
  });

  it('returns null for stored values that would have failed the seal', () => {
    expect(loadStoredSignatureImage(TRUNCATED_PNG)).toBeNull();
    expect(loadStoredSignatureImage('x')).toBeNull();
  });
});
