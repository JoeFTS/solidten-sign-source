import { describe, expect, it } from 'vitest';

import { AppError } from '../../errors/app-error';
import {
  assertFieldCountWithinLimit,
  assertFieldSaveWithinLimit,
  countPlaceholderFields,
  FIELD_LIMIT_MESSAGE,
  FIELD_REMOVAL_LIMIT_MESSAGE,
  isWithinFieldLimit,
  MAX_FIELDS_PER_ENVELOPE,
} from './field-count-limit';

describe('A2-30: fields per envelope are capped', () => {
  it('allows real use up to the limit', () => {
    expect(isWithinFieldLimit(0)).toBe(true);
    expect(isWithinFieldLimit(300)).toBe(true);
    expect(() => assertFieldCountWithinLimit(MAX_FIELDS_PER_ENVELOPE)).not.toThrow();
  });

  it('refuses more than the limit with a plain 400', () => {
    expect(isWithinFieldLimit(MAX_FIELDS_PER_ENVELOPE + 1)).toBe(false);

    try {
      assertFieldCountWithinLimit(6001);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ code: 'INVALID_BODY', statusCode: 400 });
      expect((error as AppError).message).toContain(`at most ${MAX_FIELDS_PER_ENVELOPE} fields`);
    }
  });
});

describe('A2-30 review: a whole-list save on an envelope above the cap', () => {
  it('lets a normal save through', () => {
    expect(() => assertFieldSaveWithinLimit({ existingCount: 10, nextCount: 12, removedCount: 3 })).not.toThrow();
    expect(() =>
      assertFieldSaveWithinLimit({ existingCount: 0, nextCount: MAX_FIELDS_PER_ENVELOPE, removedCount: 0 }),
    ).not.toThrow();
  });

  it('refuses a list above the cap on a normal envelope', () => {
    expect(() => assertFieldSaveWithinLimit({ existingCount: 10, nextCount: 1001, removedCount: 0 })).toThrow(
      FIELD_LIMIT_MESSAGE,
    );
  });

  it('lets an oversized envelope keep its count or shrink in steps, never grow', () => {
    expect(() => assertFieldSaveWithinLimit({ existingCount: 6000, nextCount: 6000, removedCount: 0 })).not.toThrow();
    expect(() =>
      assertFieldSaveWithinLimit({ existingCount: 6000, nextCount: 5000, removedCount: 1000 }),
    ).not.toThrow();
    expect(() => assertFieldSaveWithinLimit({ existingCount: 6000, nextCount: 6001, removedCount: 0 })).toThrow(
      FIELD_LIMIT_MESSAGE,
    );
  });

  it('refuses one save that removes more than the cap (the long lock hold)', () => {
    expect(() => assertFieldSaveWithinLimit({ existingCount: 6000, nextCount: 1, removedCount: 5999 })).toThrow(
      FIELD_REMOVAL_LIMIT_MESSAGE,
    );
  });

  it('counts one field per PDF placeholder', () => {
    expect(
      countPlaceholderFields([{ placeholders: [1, 2, 3] }, { placeholders: undefined }, { placeholders: [4] }]),
    ).toBe(4);
  });
});
