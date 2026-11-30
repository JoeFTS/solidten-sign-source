import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

import { PDFDocument } from '@cantoo/pdf-lib';
import type { FieldWithSignature } from '@documenso/prisma/types/field-with-signature';
import { FieldType, Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { checkSignatureImageDecodes } from './assert-signature-image';
import { embedStoredSignaturePng } from './embed-stored-signature-png';
import { insertFieldInPDFV1 } from './insert-field-in-pdf-v1';
import { legacy_insertFieldInPDF } from './legacy-insert-field-in-pdf';

// Solid Ten Sign (audit 2, A2-41 review): the version-1 seal embeds a stored signature image with
// pdf-lib. A PNG with a valid header and bad image data made `embedPng` throw, and the seal failed
// for good. It must now complete and leave the image out.

const crc32 = (buffer: Buffer) => {
  let crc = 0xffffffff;

  for (const byte of buffer) {
    let c = (crc ^ byte) & 0xff;

    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }

    crc = (crc >>> 8) ^ c;
  }

  return (crc ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));

  return Buffer.concat([length, body, crc]);
};

const png = (idat: Buffer) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(4, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);

  return `data:image/png;base64,${bytes.toString('base64')}`;
};

// A 4x4 RGBA image: each row is a filter byte and 16 bytes of pixels.
const GOOD_PNG = png(deflateSync(Buffer.alloc(4 * 17, 0x80)));

// A valid PNG header (4x4, CRCs right) whose IDAT is not deflate data.
const BAD_IDAT_PNG = png(Buffer.from('this is not deflate data at all!!'));

const fontsDir = path.resolve(__dirname, '../../../../apps/remix/public/fonts');

beforeAll(() => {
  vi.stubGlobal('fetch', async (url: string) => {
    const file = await readFile(path.join(fontsDir, path.basename(String(url))));

    return new Response(file);
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const signatureField = (signatureImageAsBase64: string) =>
  ({
    id: 1,
    secondaryId: 'f_1',
    envelopeId: 'env_1',
    envelopeItemId: 'item_1',
    recipientId: 1,
    type: FieldType.SIGNATURE,
    page: 1,
    positionX: new Prisma.Decimal(10),
    positionY: new Prisma.Decimal(10),
    width: new Prisma.Decimal(30),
    height: new Prisma.Decimal(10),
    customText: '',
    inserted: true,
    fieldMeta: null,
    signature: {
      id: 1,
      recipientId: 1,
      fieldId: 1,
      created: new Date(),
      signatureImageAsBase64,
      typedSignature: null,
    },
  }) as unknown as FieldWithSignature;

const newPdf = async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);

  return pdf;
};

describe('embedStoredSignaturePng (A2-41)', () => {
  it('pdf-lib itself throws on the bad image (the case the seal must survive)', async () => {
    const pdf = await newPdf();

    await expect(pdf.embedPng(BAD_IDAT_PNG)).rejects.toThrow();
  });

  it('embeds a good image and returns null for a bad one', async () => {
    const pdf = await newPdf();

    expect((await embedStoredSignaturePng(pdf, GOOD_PNG))?.width).toBe(4);
    expect(await embedStoredSignaturePng(pdf, BAD_IDAT_PNG)).toBeNull();
    expect(await embedStoredSignaturePng(pdf, 'x')).toBeNull();
    expect(await embedStoredSignaturePng(pdf, null)).toBeNull();
  });

  it('both V1 inserters complete with the bad image, and the PDF saves', async () => {
    for (const insert of [insertFieldInPDFV1, legacy_insertFieldInPDF]) {
      const pdf = await newPdf();

      await insert(pdf, signatureField(BAD_IDAT_PNG));

      expect((await pdf.save()).length).toBeGreaterThan(0);
    }
  });

  it('both V1 inserters still draw a good image', async () => {
    for (const insert of [insertFieldInPDFV1, legacy_insertFieldInPDF]) {
      const pdf = await newPdf();
      const embed = vi.spyOn(pdf, 'embedPng');

      await insert(pdf, signatureField(GOOD_PNG));

      expect(embed).toHaveBeenCalledTimes(1);
      expect((await pdf.save()).length).toBeGreaterThan(0);
    }
  });

  it('signing refuses the bad image before it is stored', async () => {
    expect((await checkSignatureImageDecodes(GOOD_PNG)).ok).toBe(true);
    expect((await checkSignatureImageDecodes(BAD_IDAT_PNG)).ok).toBe(false);
  });
});
