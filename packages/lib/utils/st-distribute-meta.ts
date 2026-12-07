type ResolveStDialogFieldValueOptions = {
  /** The value stored on the document when the dialog opened. */
  stored: string | null | undefined;
  /** The starting value the dialog showed when nothing was stored (sender address, team standard). */
  prefill: string | null | undefined;
  /** The value in the field when the user pressed Send. */
  submitted: string | null | undefined;
};

/**
 * What the Send dialog writes for one of Reply To, Subject, Message.
 *
 * - `undefined`: write nothing. The field still holds what was stored, or the prefilled default the
 *   user did not change. A default is never stored as "typed on the document", so a later change of
 *   the team standard (or of the sender) still applies.
 * - `''`: the user emptied a stored value: clear it, so the default order applies.
 * - any other string: the user typed it for this document.
 */
export const resolveStDialogFieldValue = ({
  stored,
  prefill,
  submitted,
}: ResolveStDialogFieldValueOptions): string | undefined => {
  const value = submitted ?? '';
  const storedValue = stored ?? '';

  if (value === storedValue) {
    return undefined;
  }

  if (!storedValue && prefill && value === prefill) {
    return undefined;
  }

  return value;
};
