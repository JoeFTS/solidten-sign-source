import { FieldType } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { checkFieldValue } from './field-value-rules';
import { getReadOnlyIdentityValue } from './read-only-identity-value';

// Solid Ten Sign (audit 2, A2-27 review).
const person = { name: 'Bob Smith', email: 'Bob@Example.com' };

describe('getReadOnlyIdentityValue', () => {
  it('gives the stored name, its initials and the lower-case email for read-only fields', () => {
    expect(
      getReadOnlyIdentityValue({ type: FieldType.NAME, fieldMeta: { type: 'name', readOnly: true } }, person),
    ).toBe('Bob Smith');
    expect(
      getReadOnlyIdentityValue({ type: FieldType.INITIALS, fieldMeta: { type: 'initials', readOnly: true } }, person),
    ).toBe('BS');
    expect(
      getReadOnlyIdentityValue({ type: FieldType.EMAIL, fieldMeta: { type: 'email', readOnly: true } }, person),
    ).toBe('bob@example.com');
  });

  it('gives nothing for a field that is not read-only, another type, or a person without the value', () => {
    expect(getReadOnlyIdentityValue({ type: FieldType.NAME, fieldMeta: { type: 'name' } }, person)).toBeUndefined();
    expect(getReadOnlyIdentityValue({ type: FieldType.NAME, fieldMeta: null }, person)).toBeUndefined();
    expect(
      getReadOnlyIdentityValue({ type: FieldType.TEXT, fieldMeta: { type: 'text', readOnly: true } }, person),
    ).toBeUndefined();
    expect(
      getReadOnlyIdentityValue({ type: FieldType.NAME, fieldMeta: { type: 'name', readOnly: true } }, { name: ' ' }),
    ).toBeUndefined();
    expect(
      getReadOnlyIdentityValue({ type: FieldType.EMAIL, fieldMeta: { type: 'email', readOnly: true } }, null),
    ).toBeUndefined();
  });

  it('the value it gives passes the read-only rule', () => {
    for (const [type, meta] of [
      [FieldType.NAME, 'name'],
      [FieldType.INITIALS, 'initials'],
      [FieldType.EMAIL, 'email'],
    ] as const) {
      const field = { type, fieldMeta: { type: meta, readOnly: true } };

      expect(
        checkFieldValue({
          field,
          value: getReadOnlyIdentityValue(field, person),
          representation: 'option-value',
          isRequired: true,
          recipient: person,
        }).result,
      ).toBe('ok');
    }
  });
});
