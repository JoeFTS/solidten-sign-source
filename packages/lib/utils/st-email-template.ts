import { renderCustomEmailTemplate } from './render-custom-email-template';

export type StEmailTemplateVariables = {
  'signer.name': string;
  'signer.email': string;
  'document.name': string;
  'sender.name': string;
  'sender.email': string;
  'team.name': string;
};

// Placeholder values are inserted once and never scanned again (String.replace with a callback), so a
// title or name that itself contains "{signer.email}" stays literal text.
export const ST_EMAIL_PLACEHOLDERS = [
  '{signer.name}',
  '{signer.email}',
  '{document.name}',
  '{sender.name}',
  '{sender.email}',
  '{team.name}',
] as const;

/**
 * A mail header value on one line. Nodemailer folds headers itself; this is a second guard so a
 * document title or signer name with a line break can never start a new header.
 */
export const toStSingleLine = (value: string) => value.replace(/[\r\n\v\f\p{Zl}\p{Zp}]+/gu, ' ').trim();

type ResolveStEmailSubjectOptions = {
  documentSubject: string | null | undefined;
  standardSubject: string | null | undefined;
  /** Final text, already holding the document title; it is not scanned for placeholders. */
  builtInSubject: string;
  variables: StEmailTemplateVariables;
  /** For reminders: wraps a document or standard subject (for example "Reminder: ..."). */
  wrap?: (renderedSubject: string) => string;
};

/**
 * Subject order: (1) the document's own subject, (2) the team or organisation standard, (3) built-in.
 */
export const resolveStEmailSubject = ({
  documentSubject,
  standardSubject,
  builtInSubject,
  variables,
  wrap = (renderedSubject) => renderedSubject,
}: ResolveStEmailSubjectOptions) => {
  const template = documentSubject || standardSubject;

  if (!template) {
    return toStSingleLine(builtInSubject);
  }

  return toStSingleLine(wrap(renderCustomEmailTemplate(template, variables)));
};

/**
 * The message template before rendering: (1) the document's own, (2) the standard, else empty
 * (the caller then uses its built-in text, which is unchanged).
 */
export const resolveStEmailMessageTemplate = ({
  documentMessage,
  standardMessage,
}: {
  documentMessage: string | null | undefined;
  standardMessage: string | null | undefined;
}) => documentMessage || standardMessage || '';
