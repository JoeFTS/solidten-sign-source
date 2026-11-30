/**
 * Solid Ten Sign (audit 2: A2-1, A2-2, A2-3, A2-4, A2-41, A2-43): the limits on what a visitor,
 * a link holder or a signer can send, and the pure checks that enforce them. Every number sits
 * well above what the product's own pages send, so normal use never meets a limit.
 *
 * This file has no server-only imports, so the value rules (field-value-rules.ts) can use it.
 */

/** Largest JSON body for a tRPC call (the upload route has its own limit). nginx allows 6 MB. */
export const TRPC_JSON_BODY_MAX_BYTES = 6 * 1024 * 1024;

/**
 * Shape limits on any tRPC input, checked before zod parses it. In zod 3 a `.max()` on an array
 * still parses every element and records an issue for each bad one, so a long list of junk costs
 * memory in proportion to its length. These limits stop that before zod starts.
 */
export const TRPC_INPUT_MAX_ARRAY_LENGTH = 5000;
export const TRPC_INPUT_MAX_VALUES = 100_000;
export const TRPC_INPUT_MAX_DEPTH = 64;

/** A zod error message lists at most this many issues (the rest are counted). */
export const ZOD_ERROR_MESSAGE_MAX_ISSUES = 20;

/** Field values one direct-link or public-form submission can carry. */
export const SIGNED_FIELD_VALUES_MAX = 500;

/** Parts one multipart (FormData) tRPC request can carry. Uploads send a payload and a few files. */
export const MULTIPART_MAX_PARTS = 256;

/** A drawn or uploaded signature: the data URL length, and the pixel size read from its header. */
export const SIGNATURE_IMAGE_MAX_LENGTH = 2 * 1024 * 1024;
export const SIGNATURE_IMAGE_MAX_SIDE = 4096;
// Solid Ten Sign (audit 2, A2-2 review): 2048 x 1024 in all (8 MB of RGBA per decode), still
// more than 5 times the largest pad output (about 928 x 406; the canvas is CSS size x 2).
export const SIGNATURE_IMAGE_MAX_PIXELS = 2048 * 1024;

/** A typed signature (the embed route already used 256). */
export const TYPED_SIGNATURE_MAX_LENGTH = 256;

/** A decline reason (the signing page allows 500). */
export const DECLINE_REASON_MAX_LENGTH = 2000;

/** Name and initials field values. */
export const NAME_FIELD_MAX_LENGTH = 255;
export const INITIALS_FIELD_MAX_LENGTH = 64;

/** Any other text value (a text field without its own character limit, a number, a dropdown). */
export const FIELD_TEXT_MAX_LENGTH = 10_000;

/** The certificate draws at most this many characters of one signer-given text. */
export const CERTIFICATE_TEXT_MAX_LENGTH = 2000;

export const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = [0x49, 0x48, 0x44, 0x52];

export type TLimitCheck = { ok: true } | { ok: false; reason: string };

const OK: TLimitCheck = { ok: true };
const refuse = (reason: string): TLimitCheck => ({ ok: false, reason });

/**
 * Reads the width and height from a PNG's header (signature + IHDR chunk), without decoding the
 * image. Returns null when the bytes do not start like a PNG.
 */
export const readPngDimensions = (bytes: Uint8Array): { width: number; height: number } | null => {
  if (bytes.length < 24) {
    return null;
  }

  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return null;
    }
  }

  for (let i = 0; i < IHDR.length; i++) {
    if (bytes[12 + i] !== IHDR[i]) {
      return null;
    }
  }

  const readUint32 = (offset: number) =>
    ((bytes[offset] << 24) >>> 0) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3];

  return { width: readUint32(16), height: readUint32(20) };
};

const decodeBase64Prefix = (base64: string, byteCount: number): Uint8Array => {
  // 4 base64 characters hold 3 bytes.
  const chars = base64.slice(0, Math.ceil(byteCount / 3) * 4);
  const binary = atob(chars);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
};

/**
 * Checks a signature image data URL without decoding the pixels: PNG data URL, clean base64,
 * at most SIGNATURE_IMAGE_MAX_LENGTH long, and a header whose size is within the pixel limits.
 * The server also decodes the image once (assertSignatureImageDecodes) after this passes.
 */
export const checkSignatureImageDataUrl = (value: string): TLimitCheck => {
  if (!value.startsWith(PNG_DATA_URL_PREFIX)) {
    return refuse('needs a PNG image.');
  }

  if (value.length > SIGNATURE_IMAGE_MAX_LENGTH) {
    return refuse('has an image that is too large.');
  }

  const payload = value.slice(PNG_DATA_URL_PREFIX.length);

  if (payload.length % 4 !== 0 || !BASE64_PATTERN.test(payload)) {
    return refuse('has an image that is not a valid PNG.');
  }

  const dimensions = readPngDimensions(decodeBase64Prefix(payload, 24));

  if (!dimensions || dimensions.width === 0 || dimensions.height === 0) {
    return refuse('has an image that is not a valid PNG.');
  }

  if (
    dimensions.width > SIGNATURE_IMAGE_MAX_SIDE ||
    dimensions.height > SIGNATURE_IMAGE_MAX_SIDE ||
    dimensions.width * dimensions.height > SIGNATURE_IMAGE_MAX_PIXELS
  ) {
    return refuse('has an image with too many pixels.');
  }

  return OK;
};

/** The length limit for a field value of this type, or null when the type has its own rule. */
export const getFieldValueMaxLength = (fieldType: string): number | null => {
  switch (fieldType) {
    case 'NAME':
      return NAME_FIELD_MAX_LENGTH;
    case 'INITIALS':
      return INITIALS_FIELD_MAX_LENGTH;
    case 'SIGNATURE':
    case 'FREE_SIGNATURE':
      // A typed signature; an image is checked by checkSignatureImageDataUrl.
      return TYPED_SIGNATURE_MAX_LENGTH;
    case 'TEXT':
      // Solid Ten Sign (audit 2, A2-43 review): also the upper bound of a sender-set
      // characterLimit (the field's own lower limit still applies through validateTextField).
      return FIELD_TEXT_MAX_LENGTH;
    case 'EMAIL':
      // The email rule has its own 254 limit.
      return null;
    default:
      return FIELD_TEXT_MAX_LENGTH;
  }
};

/** Checks a decline reason's length. */
export const checkDeclineReason = (reason: string): TLimitCheck =>
  reason.length > DECLINE_REASON_MAX_LENGTH
    ? refuse(`The reason must be ${DECLINE_REASON_MAX_LENGTH} characters or fewer.`)
    : OK;

/** Shortens a signer-given text for drawing on the certificate (the stored value is unchanged). */
export const capCertificateText = (text: string, max = CERTIFICATE_TEXT_MAX_LENGTH): string =>
  text.length > max ? `${text.slice(0, max)}…` : text;

/**
 * Checks the shape of a parsed tRPC input before zod parses it: no array longer than
 * TRPC_INPUT_MAX_ARRAY_LENGTH, at most TRPC_INPUT_MAX_VALUES values in all, nesting at most
 * TRPC_INPUT_MAX_DEPTH deep. Values that are not plain arrays or objects (FormData, File, Date)
 * count as one value. The walk stops at the first breach, so its cost is bounded.
 */
export const checkInputShape = (input: unknown): TLimitCheck => {
  let values = 0;
  const stack: Array<{ value: unknown; depth: number }> = [{ value: input, depth: 0 }];

  while (stack.length > 0) {
    const { value, depth } = stack.pop() as { value: unknown; depth: number };

    values++;

    if (values > TRPC_INPUT_MAX_VALUES) {
      return refuse('The request has too many values.');
    }

    if (value === null || typeof value !== 'object') {
      continue;
    }

    const isArray = Array.isArray(value);
    const isPlainObject = !isArray && Object.getPrototypeOf(value) === Object.prototype;

    if (!isArray && !isPlainObject) {
      continue;
    }

    if (depth >= TRPC_INPUT_MAX_DEPTH) {
      return refuse('The request is nested too deeply.');
    }

    if (isArray) {
      if (value.length > TRPC_INPUT_MAX_ARRAY_LENGTH) {
        return refuse('The request has a list that is too long.');
      }

      for (const item of value) {
        stack.push({ value: item, depth: depth + 1 });
      }
    } else {
      for (const key in value) {
        stack.push({ value: (value as Record<string, unknown>)[key], depth: depth + 1 });

        // Count keys as they are pushed, so a huge object stops early.
        if (stack.length > TRPC_INPUT_MAX_VALUES) {
          return refuse('The request has too many values.');
        }
      }
    }
  }

  return OK;
};

/** Checks the part count of a multipart body. */
export const checkMultipartPartCount = (count: number): TLimitCheck =>
  count > MULTIPART_MAX_PARTS ? refuse('The upload has too many parts.') : OK;
