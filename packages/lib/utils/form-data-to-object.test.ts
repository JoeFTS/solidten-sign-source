import { describe, expect, it } from 'vitest';

import { AppError } from '../errors/app-error';
import { formDataToObject, searchParamsToLists } from './form-data-to-object';
import { MULTIPART_MAX_PARTS } from './signer-input-limits';

describe('A2-4: FormData to object', () => {
  it('keeps one value per name and makes a list of repeated names', () => {
    const data = new FormData();
    data.append('payload', '{"a":1}');
    data.append('files', 'one');
    data.append('files', 'two');

    expect(formDataToObject(data)).toEqual({ payload: '{"a":1}', files: ['one', 'two'] });
  });

  it('refuses the verifier-sized body of tens of thousands of tiny parts, quickly', () => {
    const data = new FormData();

    for (let i = 0; i < 60_000; i++) {
      data.append(`k${i}`, 'x');
    }

    const started = performance.now();

    expect(() => formDataToObject(data)).toThrow(AppError);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('accepts a body at the part limit', () => {
    const data = new FormData();

    for (let i = 0; i < MULTIPART_MAX_PARTS; i++) {
      data.append('files', 'x');
    }

    expect((formDataToObject(data).files as unknown[]).length).toBe(MULTIPART_MAX_PARTS);
  });

  it('turns a URL-encoded body into lists in one pass', () => {
    expect(searchParamsToLists(new URLSearchParams('a=1&b=2&a=3'))).toEqual({ a: ['1', '3'], b: ['2'] });

    const many = new URLSearchParams();
    for (let i = 0; i < 200_000; i++) {
      many.append('a', '1');
    }

    const started = performance.now();
    expect(searchParamsToLists(many).a).toHaveLength(200_000);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('A2-1 review: the JSON payload part of a multipart body', () => {
  it('refuses a payload whose list is over the input shape limit', () => {
    const data = new FormData();
    data.append('payload', JSON.stringify({ recipients: Array.from({ length: 6000 }, () => ({})) }));

    expect(() => formDataToObject(data)).toThrow(AppError);
  });

  it('keeps a normal payload and text that is not JSON', () => {
    const data = new FormData();
    const payload = JSON.stringify({ title: 'Contract', recipients: [{ email: 'a@x.io' }] });
    data.append('payload', payload);
    data.append('note', '[not json');

    expect(formDataToObject(data)).toEqual({ payload, note: '[not json' });
  });
});
