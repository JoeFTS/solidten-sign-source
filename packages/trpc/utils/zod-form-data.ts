import { APP_DOCUMENT_UPLOAD_SIZE_LIMIT } from '@documenso/lib/constants/app';
import {
  BRANDING_LOGO_ALLOWED_TYPES,
  BRANDING_LOGO_MAX_SIZE_BYTES,
  BRANDING_LOGO_MAX_SIZE_MB,
} from '@documenso/lib/constants/branding';
import {
  APP_CONTENT_IMAGE_MIME_TYPES,
  APP_CONTENT_IMAGE_UPLOAD_SIZE_LIMIT,
} from '@documenso/lib/constants/envelope-content';
import { formatMegabyteLimit, megabytesToBytes } from '@documenso/lib/universal/unit-convertions';
import { formDataToObject } from '@documenso/lib/utils/form-data-to-object';
import type { ZodRawShape } from 'zod';
import z from 'zod';
import { zfd } from 'zod-form-data';

/**
 * A `zfd.file()` schema with a max file size constraint based on
 * `APP_DOCUMENT_UPLOAD_SIZE_LIMIT`. Use this instead of bare `zfd.file()`
 * to ensure server-side file size validation.
 */
export const zfdFile = () => {
  const maxBytes = megabytesToBytes(APP_DOCUMENT_UPLOAD_SIZE_LIMIT);

  return zfd.file().refine((file) => file.size <= maxBytes, {
    message: `File cannot be larger than ${formatMegabyteLimit(APP_DOCUMENT_UPLOAD_SIZE_LIMIT)}`,
  });
};

/**
 * A `zfd.file()` schema constrained to branding-logo images: size-limited and
 * restricted to a MIME allowlist. Use for server-side branding logo uploads.
 */
export const zfdBrandingImageFile = () => {
  return zfd
    .file()
    .refine((file) => file.size <= BRANDING_LOGO_MAX_SIZE_BYTES, {
      message: `File cannot be larger than ${formatMegabyteLimit(BRANDING_LOGO_MAX_SIZE_MB)}`,
    })
    .refine((file) => BRANDING_LOGO_ALLOWED_TYPES.includes(file.type), {
      message: 'File must be a JPG, PNG, or WebP image',
    });
};

/**
 * The declared MIME type is client controlled so this is only an early
 * rejection; the bytes are verified while the image is normalized.
 */
export const zfdContentImageFile = () => {
  return zfd
    .file()
    .refine((file) => file.size <= megabytesToBytes(APP_CONTENT_IMAGE_UPLOAD_SIZE_LIMIT), {
      message: `File cannot be larger than ${formatMegabyteLimit(APP_CONTENT_IMAGE_UPLOAD_SIZE_LIMIT)}`,
    })
    .refine((file) => APP_CONTENT_IMAGE_MIME_TYPES.some((accepted) => accepted === file.type), {
      message: 'File must be a PNG, JPEG or WebP image',
    });
};

/**
 * This helper takes the place of the `z.object` at the root of your schema.
 * It wraps your schema in a `z.preprocess` that extracts all the data out of a `FormData`
 * and transforms it into a regular object.
 * If the `FormData` contains multiple entries with the same field name,
 * it will automatically turn that field into an array.
 *
 * This is used instead of `zfd.formData()` because it receives `undefined`
 * somewhere in the pipeline of our openapi schema generation and throws
 * an error. This provides the same functionality as `zfd.formData()` but
 * can be considered somewhat safer.
 */
export const zodFormData = <T extends ZodRawShape>(schema: T) => {
  return z.preprocess((data) => {
    if (data instanceof FormData) {
      // Solid Ten Sign (audit 2, A2-4): one pass over the entries (the old per-key getAll walk
      // was quadratic in the part count), and a body with more parts than any route needs is
      // refused before any work on it.
      return formDataToObject(data);
    }

    return data;
  }, z.object(schema));
};
