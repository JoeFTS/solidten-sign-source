import { TRPC_JSON_BODY_MAX_BYTES } from '@documenso/lib/utils/signer-input-limits';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';

const FIELD_FILE_UPLOAD_PATH = /\/api\/trpc\/fieldFile\.upload$/;

const limit = bodyLimit({
  maxSize: TRPC_JSON_BODY_MAX_BYTES,
  onError: (c) => c.json({ error: 'The request is too large.' }, 413),
});

/**
 * Solid Ten Sign (audit 2, A2-1): caps every tRPC request body before tRPC reads it. The file
 * upload procedure has its own limit (fieldFileUploadBodyLimit) and is left to it.
 */
export const trpcBodyLimit: MiddlewareHandler = async (c, next) => {
  if (FIELD_FILE_UPLOAD_PATH.test(c.req.path)) {
    return await next();
  }

  return await limit(c, next);
};
