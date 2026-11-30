import { ZodError } from 'zod';

import { ZOD_ERROR_MESSAGE_MAX_ISSUES } from './signer-input-limits';

/**
 * Solid Ten Sign (audit 2, A2-1): zod 3's own `message` getter stringifies every issue of an error
 * (pretty-printed JSON). tRPC reads it when it wraps an input error, before our errorFormatter
 * runs, so a request with a huge list of bad values could build a string of hundreds of MB.
 */
const jsonReplacer = (_key: string, value: unknown) => (typeof value === 'bigint' ? value.toString() : value);

/**
 * The message of a zod error with at most `max` issues spelled out, as zod's own JSON list; any
 * further issues are counted in one last entry. zod 3's own `message` getter stringifies every
 * issue, and tRPC reads it when it wraps an input error (before our errorFormatter runs).
 */
export const boundedZodErrorMessage = (issues: ZodError['issues'], max = ZOD_ERROR_MESSAGE_MAX_ISSUES) => {
  if (issues.length <= max) {
    return JSON.stringify(issues, jsonReplacer, 2);
  }

  return JSON.stringify(
    [
      ...issues.slice(0, max),
      { code: 'custom', path: [], message: `${issues.length - max} more issues are not shown.` },
    ],
    jsonReplacer,
    2,
  );
};

let installed = false;

/** Makes every ZodError's message bounded (installed once, when the tRPC server loads). */
export const installBoundedZodErrorMessage = () => {
  if (installed) {
    return;
  }

  installed = true;

  Object.defineProperty(ZodError.prototype, 'message', {
    configurable: true,
    get(this: ZodError) {
      return boundedZodErrorMessage(this.issues);
    },
  });
};
