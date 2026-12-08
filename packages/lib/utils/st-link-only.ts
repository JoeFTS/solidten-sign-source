import type { TDocumentEmailSettings } from '../types/document-email';

/** The stored choice read on its own, so a bad value in another email setting cannot reset it. */
export const readLinkOnly = (emailSettings: unknown): boolean | undefined => {
  if (typeof emailSettings !== 'object' || emailSettings === null) {
    return undefined;
  }

  const value = (emailSettings as { completedCopyLinkOnly?: unknown }).completedCopyLinkOnly;

  return typeof value === 'boolean' ? value : undefined;
};

/**
 * Email settings that leave the link-only choice out take it from `fallback`: the team default
 * when a document is created, the stored value when one is updated. Without this, an API call or
 * an older form that sends the other email settings would silently turn a confidential document
 * back to attaching the PDF.
 */
export const withLinkOnlyFrom = <T extends TDocumentEmailSettings | null | undefined>(
  next: T,
  fallback: unknown,
): T => {
  if (!next || next.completedCopyLinkOnly !== undefined) {
    return next;
  }

  const fallbackValue = readLinkOnly(fallback);

  return fallbackValue === undefined ? next : { ...next, completedCopyLinkOnly: fallbackValue };
};
