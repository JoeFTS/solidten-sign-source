import { isBase64Image } from '../constants/signatures';
import { AppError, AppErrorCode } from '../errors/app-error';
import { TYPED_SIGNATURE_MAX_LENGTH } from './signer-input-limits';

/**
 * Solid Ten Sign (audit 2, A2-43 review): whether a submitted signature value is an image. The
 * caller's `isBase64` flag wins when it is sent; without it, the value itself decides (a PNG data
 * URL is an image). A route must use this ONE answer both for the value check and for storage:
 * the direct link checked `isBase64 ?? isBase64Image(value)` but stored by the raw flag, so a
 * 2 MB PNG data URL sent without the flag passed the image rule and was stored as a typed
 * signature.
 */
export const isSignatureImageValue = (isBase64: boolean | undefined | null, value: string) =>
  isBase64 ?? isBase64Image(value);

/**
 * Splits a signature field's value into the two stored columns. A typed signature longer than
 * TYPED_SIGNATURE_MAX_LENGTH is refused (400) here, at the storage point, whatever flags the
 * caller sent (the value rules refuse it first; this is the last check before the write).
 */
export const splitSignatureValue = ({
  isSignatureField,
  isImage,
  value,
  fieldName,
}: {
  isSignatureField: boolean;
  isImage: boolean;
  value: string;
  fieldName: string;
}): { signatureImageAsBase64: string | undefined; typedSignature: string | undefined } => {
  if (!isSignatureField) {
    return { signatureImageAsBase64: undefined, typedSignature: undefined };
  }

  if (isImage) {
    return { signatureImageAsBase64: value, typedSignature: undefined };
  }

  if (value.length > TYPED_SIGNATURE_MAX_LENGTH) {
    const message = `${fieldName} is too long. It takes at most ${TYPED_SIGNATURE_MAX_LENGTH} characters.`;

    throw new AppError(AppErrorCode.INVALID_BODY, { message, userMessage: message, statusCode: 400 });
  }

  return { signatureImageAsBase64: undefined, typedSignature: value };
};
