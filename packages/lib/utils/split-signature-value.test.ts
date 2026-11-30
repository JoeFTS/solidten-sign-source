import { describe, expect, it } from 'vitest';

import { AppError } from '../errors/app-error';
import { SIGNATURE_IMAGE_MAX_LENGTH, TYPED_SIGNATURE_MAX_LENGTH } from './signer-input-limits';
import { isSignatureImageValue, splitSignatureValue } from './split-signature-value';

// Solid Ten Sign (audit 2, A2-43 review): the direct link checked a signature value as an image
// when `isBase64` was left out, but stored it as a typed signature by the raw flag.

const ONE_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// A PNG data URL near the image cap: passes the image byte limit, far over the typed cap.
const BIG_PNG_URL = `${ONE_PIXEL_PNG}${'A'.repeat(SIGNATURE_IMAGE_MAX_LENGTH - ONE_PIXEL_PNG.length - 16)}`;

const fieldName = 'The "Signature" field';

describe('isSignatureImageValue', () => {
  it('follows the flag when it is sent, else the value', () => {
    expect(isSignatureImageValue(true, 'x')).toBe(true);
    expect(isSignatureImageValue(false, ONE_PIXEL_PNG)).toBe(false);
    expect(isSignatureImageValue(undefined, ONE_PIXEL_PNG)).toBe(true);
    expect(isSignatureImageValue(undefined, 'Jane Q. Public')).toBe(false);
  });
});

describe('splitSignatureValue', () => {
  it('stores an image as an image and a short typed name as typed', () => {
    expect(splitSignatureValue({ isSignatureField: true, isImage: true, value: ONE_PIXEL_PNG, fieldName })).toEqual({
      signatureImageAsBase64: ONE_PIXEL_PNG,
      typedSignature: undefined,
    });
    expect(splitSignatureValue({ isSignatureField: true, isImage: false, value: 'Jane', fieldName })).toEqual({
      signatureImageAsBase64: undefined,
      typedSignature: 'Jane',
    });
    expect(splitSignatureValue({ isSignatureField: false, isImage: false, value: 'x', fieldName })).toEqual({
      signatureImageAsBase64: undefined,
      typedSignature: undefined,
    });
  });

  it('refuses a typed value over the typed cap, whatever flag was sent', () => {
    expect(() =>
      splitSignatureValue({ isSignatureField: true, isImage: false, value: BIG_PNG_URL, fieldName }),
    ).toThrow(AppError);
    expect(() =>
      splitSignatureValue({
        isSignatureField: true,
        isImage: false,
        value: 'x'.repeat(TYPED_SIGNATURE_MAX_LENGTH + 1),
        fieldName,
      }),
    ).toThrow(AppError);
  });

  it('with no flag, the check and the storage agree: a big PNG URL is never stored as typed', () => {
    const isImage = isSignatureImageValue(undefined, BIG_PNG_URL);
    const stored = splitSignatureValue({ isSignatureField: true, isImage, value: BIG_PNG_URL, fieldName });

    // It is stored as an image, so the image rule and the decode check judge it, not the typed cap.
    expect(stored.typedSignature).toBeUndefined();
    expect(stored.signatureImageAsBase64).toBe(BIG_PNG_URL);
  });
});
