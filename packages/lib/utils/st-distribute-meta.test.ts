import { describe, expect, it } from 'vitest';

import { resolveStDialogFieldValue } from './st-distribute-meta';

describe('Solid Ten Sign: what the Send dialog stores as "typed on the document"', () => {
  it('a prefilled default the user did not change is not stored', () => {
    expect(resolveStDialogFieldValue({ stored: null, prefill: 'Standard', submitted: 'Standard' })).toBeUndefined();
  });

  it('a changed value is stored', () => {
    expect(resolveStDialogFieldValue({ stored: null, prefill: 'Standard', submitted: 'Standard!' })).toBe('Standard!');
    expect(resolveStDialogFieldValue({ stored: 'Old', prefill: null, submitted: 'New' })).toBe('New');
  });

  it('emptying a prefilled default stores nothing (the default order applies)', () => {
    expect(resolveStDialogFieldValue({ stored: null, prefill: 'Standard', submitted: '' })).toBeUndefined();
    expect(resolveStDialogFieldValue({ stored: null, prefill: 'Standard', submitted: undefined })).toBeUndefined();
  });

  it('emptying a stored value clears it', () => {
    expect(
      resolveStDialogFieldValue({ stored: 'typed@example.com', prefill: 'x@example.com', submitted: undefined }),
    ).toBe('');
  });

  it('an unchanged stored value is left alone, also when it equals the default', () => {
    expect(
      resolveStDialogFieldValue({ stored: 'Standard', prefill: 'Standard', submitted: 'Standard' }),
    ).toBeUndefined();
  });
});
