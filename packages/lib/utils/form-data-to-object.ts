import { AppError, AppErrorCode } from '../errors/app-error';
import { checkInputShape, checkMultipartPartCount } from './signer-input-limits';

/**
 * Solid Ten Sign (audit 2, A2-4): turns a FormData into a plain object in one pass over its
 * entries. A name that appears more than once becomes a list, as zod-form-data does. A body with
 * more than MULTIPART_MAX_PARTS parts is refused (400) as soon as the count passes the limit.
 */
export const formDataToObject = (data: FormData): Record<string, unknown> => {
  const grouped = new Map<string, FormDataEntryValue[]>();
  let count = 0;

  for (const [key, value] of data.entries()) {
    count++;

    const check = checkMultipartPartCount(count);

    if (!check.ok) {
      throw new AppError(AppErrorCode.INVALID_BODY, {
        message: check.reason,
        userMessage: check.reason,
        statusCode: 400,
      });
    }

    const values = grouped.get(key);

    if (values) {
      values.push(value);
    } else {
      grouped.set(key, [value]);
    }
  }

  const result: Record<string, unknown> = {};

  for (const [key, values] of grouped) {
    for (const value of values) {
      assertJsonPartShape(value);
    }

    result[key] = values.length > 1 ? values : values[0];
  }

  return result;
};

/**
 * Solid Ten Sign (audit 2, A2-1 review): a multipart route reads its JSON `payload` part with
 * zfd.json inside zod, after the tRPC shape guard counted the whole FormData as one value. A
 * part that is JSON gets the same shape limits here, before zod parses it.
 */
const assertJsonPartShape = (value: FormDataEntryValue) => {
  if (typeof value !== 'string') {
    return;
  }

  const start = value.trimStart()[0];

  if (start !== '{' && start !== '[') {
    return;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(value);
  } catch {
    // Not JSON after all: zod refuses it as before.
    return;
  }

  const check = checkInputShape(parsed);

  if (!check.ok) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: check.reason,
      userMessage: check.reason,
      statusCode: 400,
    });
  }
};

/** The same single pass for a URL-encoded body: every name maps to the list of its values. */
export const searchParamsToLists = (params: URLSearchParams): Record<string, string[]> => {
  const result: Record<string, string[]> = {};

  for (const [key, value] of params) {
    if (Object.hasOwn(result, key)) {
      result[key].push(value);
    } else {
      result[key] = [value];
    }
  }

  return result;
};
