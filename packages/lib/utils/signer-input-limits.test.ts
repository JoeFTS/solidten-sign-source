import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { boundedZodErrorMessage, installBoundedZodErrorMessage } from './bounded-zod-error';
import {
  CERTIFICATE_TEXT_MAX_LENGTH,
  capCertificateText,
  checkDeclineReason,
  checkInputShape,
  checkMultipartPartCount,
  checkSignatureImageDataUrl,
  DECLINE_REASON_MAX_LENGTH,
  getFieldValueMaxLength,
  MULTIPART_MAX_PARTS,
  readPngDimensions,
  SIGNATURE_IMAGE_MAX_LENGTH,
  TRPC_INPUT_MAX_ARRAY_LENGTH,
  TRPC_INPUT_MAX_DEPTH,
  TRPC_INPUT_MAX_VALUES,
  ZOD_ERROR_MESSAGE_MAX_ISSUES,
} from './signer-input-limits';

/** A PNG header (signature + IHDR) with this size, followed by `extra` zero bytes, as a data URL. */
const pngDataUrl = (width: number, height: number, extra = 16) => {
  const bytes = new Uint8Array(33 + extra);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);

  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;
};

describe('A2-1: input shape before zod parses it', () => {
  it('refuses the verifier-sized list of junk elements (~1 MB of `0,`)', () => {
    const signedFieldValues = new Array(500_000).fill(0);

    expect(checkInputShape({ directTemplateToken: 'x', signedFieldValues }).ok).toBe(false);
  });

  it('refuses a list one longer than the limit and accepts one at the limit', () => {
    expect(checkInputShape({ list: new Array(TRPC_INPUT_MAX_ARRAY_LENGTH).fill(1) }).ok).toBe(true);
    expect(checkInputShape({ list: new Array(TRPC_INPUT_MAX_ARRAY_LENGTH + 1).fill(1) }).ok).toBe(false);
  });

  it('refuses too many values spread over short lists and wide objects', () => {
    const lists = Array.from({ length: 50 }, () => new Array(TRPC_INPUT_MAX_ARRAY_LENGTH).fill(0));
    expect(checkInputShape({ lists }).ok).toBe(false);

    const wide: Record<string, number> = {};
    for (let i = 0; i <= TRPC_INPUT_MAX_VALUES; i++) {
      wide[`k${i}`] = i;
    }
    expect(checkInputShape(wide).ok).toBe(false);
  });

  it('refuses deep nesting', () => {
    let deep: unknown = 1;
    for (let i = 0; i <= TRPC_INPUT_MAX_DEPTH; i++) {
      deep = [deep];
    }
    expect(checkInputShape(deep).ok).toBe(false);
  });

  it('accepts normal inputs and treats FormData and Dates as one value', () => {
    expect(checkInputShape(undefined).ok).toBe(true);
    expect(
      checkInputShape({
        directTemplateToken: 'abc',
        templateUpdatedAt: new Date(),
        signedFieldValues: Array.from({ length: 40 }, (_, i) => ({ token: '', fieldId: i, value: 'Jane' })),
      }).ok,
    ).toBe(true);
    expect(checkInputShape(new FormData()).ok).toBe(true);
  });

  it('bounds a zod error message to the first issues (unbounded before the fix)', () => {
    const schema = z.object({ list: z.array(z.object({ token: z.string(), fieldId: z.number() })) });
    const result = schema.safeParse({ list: new Array(5000).fill(0) });

    expect(result.success).toBe(false);

    if (result.success) {
      return;
    }

    const unbounded = JSON.stringify(result.error.issues, null, 2).length;

    installBoundedZodErrorMessage();

    const message = result.error.message;
    const parsed = JSON.parse(message) as unknown[];

    expect(parsed).toHaveLength(ZOD_ERROR_MESSAGE_MAX_ISSUES + 1);
    expect(message.length).toBeLessThan(unbounded / 50);
    expect(message).toContain('more issues are not shown');
  });

  it('keeps a small zod error message as zod writes it', () => {
    const issues = [{ code: 'custom' as const, path: ['a'], message: 'x' }];
    expect(boundedZodErrorMessage(issues)).toBe(JSON.stringify(issues, null, 2));
  });
});

describe('A2-4: multipart part count', () => {
  it('refuses more parts than any route needs', () => {
    expect(checkMultipartPartCount(3).ok).toBe(true);
    expect(checkMultipartPartCount(MULTIPART_MAX_PARTS).ok).toBe(true);
    expect(checkMultipartPartCount(MULTIPART_MAX_PARTS + 1).ok).toBe(false);
    expect(checkMultipartPartCount(120_000).ok).toBe(false);
  });
});

describe('A2-2 / A2-41: signature image header', () => {
  it('reads the PNG size from the header', () => {
    const base64 = pngDataUrl(640, 200).split(',')[1];
    expect(readPngDimensions(Buffer.from(base64, 'base64'))).toEqual({ width: 640, height: 200 });
    expect(readPngDimensions(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it('accepts a signature pad sized image', () => {
    expect(checkSignatureImageDataUrl(pngDataUrl(1600, 500))).toEqual({ ok: true });
  });

  it('refuses a huge-pixel PNG (the verifier used 30000 x 30000)', () => {
    expect(checkSignatureImageDataUrl(pngDataUrl(30000, 30000)).ok).toBe(false);
    expect(checkSignatureImageDataUrl(pngDataUrl(5000, 10)).ok).toBe(false);
    expect(checkSignatureImageDataUrl(pngDataUrl(4096, 4096)).ok).toBe(false);
  });

  it('refuses values that are not a PNG', () => {
    expect(checkSignatureImageDataUrl('x').ok).toBe(false);
    expect(checkSignatureImageDataUrl('data:image/png;base64,').ok).toBe(false);
    expect(checkSignatureImageDataUrl('data:image/png;base64,AAAA').ok).toBe(false);
    expect(checkSignatureImageDataUrl('data:image/png;base64,iVBORw0KGgoAAAA@@').ok).toBe(false);
    expect(checkSignatureImageDataUrl('data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ').ok).toBe(false);
  });

  it('refuses an image longer than the byte limit', () => {
    expect(checkSignatureImageDataUrl(pngDataUrl(100, 100, SIGNATURE_IMAGE_MAX_LENGTH)).ok).toBe(false);
  });
});

describe('A2-3 / A2-43: text lengths', () => {
  it('caps a decline reason above what the signing page allows (500)', () => {
    expect(checkDeclineReason('x'.repeat(500)).ok).toBe(true);
    expect(checkDeclineReason('x'.repeat(DECLINE_REASON_MAX_LENGTH)).ok).toBe(true);
    expect(checkDeclineReason('x'.repeat(DECLINE_REASON_MAX_LENGTH + 1)).ok).toBe(false);
  });

  it('gives each field type a length limit', () => {
    expect(getFieldValueMaxLength('NAME')).toBe(255);
    expect(getFieldValueMaxLength('INITIALS')).toBe(64);
    expect(getFieldValueMaxLength('SIGNATURE')).toBe(256);
    expect(getFieldValueMaxLength('TEXT')).toBe(10_000);
    expect(getFieldValueMaxLength('EMAIL')).toBeNull();
    expect(getFieldValueMaxLength('NUMBER')).toBe(10_000);
  });

  it('shortens certificate text and leaves short text alone', () => {
    expect(capCertificateText('Jane')).toBe('Jane');
    expect(capCertificateText('x'.repeat(1_000_000))).toHaveLength(CERTIFICATE_TEXT_MAX_LENGTH + 1);
  });
});
