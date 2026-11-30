import type { Field } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { isRequiredField } from '../utils/advanced-fields-helpers';
import { FIELD_VALUE_MATRIX } from './__fixtures__/field-value-matrix';
import { checkFieldValue, type TValueRepresentation } from './field-value-rules';

const representations: TValueRepresentation[] = ['option-value', 'option-index'];

const ONE_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** A PNG data URL whose header says this size (the pixel data is not there). */
const pngHeader = (width: number, height: number) => {
  const bytes = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);

  return `data:image/png;base64,${bytes.toString('base64')}`;
};

describe('the value rules every route uses (L round 2)', () => {
  for (const representation of representations) {
    describe(representation, () => {
      for (const row of FIELD_VALUE_MATRIX) {
        const value = row.values[representation];

        if (value === undefined) {
          continue;
        }

        it(`${row.name}: ${row.expect}`, () => {
          const field = { type: row.type, fieldMeta: row.meta };

          const check = checkFieldValue({
            field,
            value,
            representation,
            isRequired: isRequiredField(field as Field),
            isBase64: false,
            typedSignatureEnabled: row.typedSignatureEnabled ?? true,
          });

          expect(check.result).toBe(row.expect);
        });
      }
    });
  }

  it('a field hidden by field logic is not required: empty is allowed', () => {
    expect(
      checkFieldValue({
        field: { type: 'TEXT', fieldMeta: { type: 'text', required: true } },
        value: '',
        representation: 'option-index',
        isRequired: false,
      }).result,
    ).toBe('empty');
  });

  it('a drawn signature is allowed when typed signatures are off', () => {
    expect(
      checkFieldValue({
        field: { type: 'SIGNATURE', fieldMeta: { type: 'signature' } },
        // Audit 2 (A2-41): a real 1x1 PNG (the magic number alone is now refused).
        value: ONE_PIXEL_PNG,
        representation: 'option-index',
        isRequired: true,
        isBase64: true,
        typedSignatureEnabled: false,
      }).result,
    ).toBe('ok');
  });

  it('a version-1 option without text is sent as empty-value-<id>', () => {
    expect(
      checkFieldValue({
        field: {
          type: 'RADIO',
          fieldMeta: { type: 'radio', values: [{ id: 7, checked: false, value: '' }] },
        },
        value: 'empty-value-7',
        representation: 'option-value',
        isRequired: false,
      }).result,
    ).toBe('ok');
  });
});

describe('signature images and lengths (audit 2: A2-2, A2-41)', () => {
  const sign = (value: string, isBase64: boolean) =>
    checkFieldValue({
      field: { type: 'SIGNATURE', fieldMeta: { type: 'signature' } },
      value,
      representation: 'option-index',
      isRequired: true,
      isBase64,
      typedSignatureEnabled: true,
    });

  it('accepts a real PNG', () => {
    expect(sign(ONE_PIXEL_PNG, true).result).toBe('ok');
  });

  it('refuses a value the client called an image that is not a PNG (V1 isBase64 flag)', () => {
    expect(sign('x', true).result).toBe('refused');
    expect(sign('data:image/png;base64,iVBORw0KGgo=', true).result).toBe('refused');
  });

  it('refuses a PNG whose header asks for a huge number of pixels', () => {
    expect(sign(pngHeader(30000, 30000), true).result).toBe('refused');
    expect(sign(pngHeader(1600, 500), true).result).toBe('ok');
    // A2-2 review: the pixel total is capped at 2048 x 1024; a phone or desktop pad stays far below.
    expect(sign(pngHeader(2048, 1024), true).result).toBe('ok');
    expect(sign(pngHeader(4096, 2048), true).result).toBe('refused');
  });
});

describe('value lengths (audit 2: A2-3, A2-43)', () => {
  const check = (type: string, value: string, fieldMeta: unknown = undefined, isBase64 = false) =>
    checkFieldValue({
      field: { type: type as Field['type'], fieldMeta },
      value,
      representation: 'option-index',
      isRequired: true,
      isBase64,
      typedSignatureEnabled: true,
    }).result;

  it('refuses a 1 MB text value on a text field without its own limit', () => {
    expect(check('TEXT', 'x'.repeat(1_000_000), { type: 'text' })).toBe('refused');
    expect(check('TEXT', 'x'.repeat(10_000), { type: 'text' })).toBe('ok');
  });

  it('keeps the field’s own character limit when it has one', () => {
    expect(check('TEXT', 'x'.repeat(20), { type: 'text', characterLimit: 10 })).toBe('refused');
    expect(check('TEXT', 'x'.repeat(10), { type: 'text', characterLimit: 10 })).toBe('ok');
  });

  it('bounds a sender-set character limit at the text cap (A2-43 review)', () => {
    const huge = { type: 'text', characterLimit: 5_000_000 };

    expect(check('TEXT', 'x'.repeat(1_000_000), huge)).toBe('refused');
    expect(check('TEXT', 'x'.repeat(10_001), huge)).toBe('refused');
    expect(check('TEXT', 'x'.repeat(10_000), huge)).toBe('ok');
  });

  it('caps name, initials and a typed signature', () => {
    expect(check('NAME', 'x'.repeat(1_000_000))).toBe('refused');
    expect(check('NAME', 'Jane Q. Public')).toBe('ok');
    expect(check('INITIALS', 'x'.repeat(65))).toBe('refused');
    expect(check('INITIALS', 'JQP')).toBe('ok');
    expect(check('SIGNATURE', 'x'.repeat(257), { type: 'signature' })).toBe('refused');
    expect(check('SIGNATURE', 'Jane Q. Public', { type: 'signature' })).toBe('ok');
  });

  it('does not apply the typed length to a drawn image', () => {
    expect(check('SIGNATURE', ONE_PIXEL_PNG, { type: 'signature' }, true)).toBe('ok');
  });
});

describe('read-only EMAIL, NAME and INITIALS take only the server value (audit 2: A2-27)', () => {
  const recipient = { name: 'Ada Lovelace', email: 'ada@example.com' };

  const check = (type: 'EMAIL' | 'NAME' | 'INITIALS', value: string, who: typeof recipient | null = recipient) =>
    representations.map(
      (representation) =>
        checkFieldValue({
          field: { type, fieldMeta: { type: type.toLowerCase(), readOnly: true } },
          value,
          representation,
          isRequired: false,
          recipient: who,
        }).result,
    );

  it('refuses a value the signer chose', () => {
    expect(check('EMAIL', 'mallory@example.com')).toEqual(['refused', 'refused']);
    expect(check('NAME', 'Mallory')).toEqual(['refused', 'refused']);
    expect(check('INITIALS', 'ZZ')).toEqual(['refused', 'refused']);
  });

  it("accepts the recipient's own email, name and initials (the auto-sign values)", () => {
    expect(check('EMAIL', 'Ada@Example.com')).toEqual(['ok', 'ok']);
    expect(check('NAME', 'Ada Lovelace')).toEqual(['ok', 'ok']);
    expect(check('INITIALS', 'AL')).toEqual(['ok', 'ok']);
  });

  it('refuses any value when no signer is known (nothing to compare with)', () => {
    expect(check('EMAIL', 'ada@example.com', null)).toEqual(['refused', 'refused']);
    expect(check('NAME', 'Ada Lovelace', null)).toEqual(['refused', 'refused']);
  });

  it('still applies the type rules after a match (email format)', () => {
    const odd = { name: 'Ada', email: 'not an email' };

    expect(check('EMAIL', 'not an email', odd)).toEqual(['refused', 'refused']);
  });

  it('lets a signer with no stored name give their own name, within the type rules', () => {
    const unnamed = { name: '', email: 'ada@example.com' };

    expect(check('NAME', 'Ada Lovelace', unnamed)).toEqual(['ok', 'ok']);
    expect(check('NAME', 'x'.repeat(300), unnamed)).toEqual(['refused', 'refused']);
  });

  it('leaves an empty read-only field empty', () => {
    expect(check('EMAIL', '')).toEqual(['empty', 'empty']);
  });
});
