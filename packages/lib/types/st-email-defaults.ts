import { z } from 'zod';

export const ST_EMAIL_SUBJECT_MAX_LENGTH = 255;
export const ST_EMAIL_MESSAGE_MAX_LENGTH = 5000;

/**
 * The standard subject of a team or organisation. One line: it goes into a mail header. An empty
 * value is stored as null (a team inherits the organisation value, an organisation has none).
 */
export const ZStEmailSubjectSchema = z
  .string()
  .max(ST_EMAIL_SUBJECT_MAX_LENGTH)
  .refine((value) => !/[\r\n\v\f\p{Zl}\p{Zp}]/u.test(value), { message: 'The subject must be one line' })
  .transform((value) => value.trim() || null)
  .nullish();

export const ZStEmailMessageSchema = z
  .string()
  .max(ST_EMAIL_MESSAGE_MAX_LENGTH)
  .transform((value) => (value.trim() ? value : null))
  .nullish();
