import { PDFDocument, rgb, StandardFonts } from '@cantoo/pdf-lib';

export const CONTRACT_PAGE_WIDTH_PT = 612;
export const CONTRACT_PAGE_HEIGHT_PT = 792;

const MARGIN_PT = 72;
const BODY_FONT_SIZE_PT = 11;

// Word's "single" spacing for an 11 pt serif face is about 1.15 em.
export const CONTRACT_LINE_PITCH_PT = 12.65;

const SIGNATURE_BLOCK_LABELS = ['Name:', 'Title:', 'Company:', 'Signature:', 'Date:'] as const;

type SignatureBlockLabel = (typeof SIGNATURE_BLOCK_LABELS)[number];

export type ContractLine = {
  /** Where the underscores start, from the page's top-left corner, in PDF points. */
  lineX: number;
  /** The text baseline, from the page's top-left corner, in PDF points. */
  baselineY: number;
  lineWidth: number;
};

const PARAGRAPHS = [
  'This Services Agreement (the "Agreement") is entered into by and between the parties named in the signature block below. Each party agrees to the terms set out in this Agreement and in any statement of work that refers to it.',
  '1. Services. The provider shall perform the services described in each statement of work with due care and in line with generally accepted industry practice. Any change to the scope of the services must be agreed in writing by both parties.',
  '2. Fees and Payment. The client shall pay the fees set out in the statement of work within thirty days of receipt of a correct invoice. Late amounts may carry interest at the rate allowed by law.',
  '3. Confidentiality. Each party shall keep the confidential information of the other party secret and shall use it only to perform this Agreement. This duty survives the end of this Agreement for three years.',
  '4. Term and Termination. This Agreement starts on the date of the last signature and continues until either party ends it with thirty days written notice. Sections 3 and 5 survive termination.',
  '5. General. This Agreement is the entire agreement of the parties on its subject. It may be signed in counterparts and by electronic signature, each of which is an original.',
  'IN WITNESS WHEREOF, the parties have signed this Agreement as of the dates written below.',
];

const wrapText = (text: string, maxWidth: number, measure: (value: string) => number) => {
  const lines: string[] = [];
  let current = '';

  for (const word of text.split(' ')) {
    const candidate = current ? `${current} ${word}` : word;

    if (measure(candidate) > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }

  if (current) {
    lines.push(current);
  }

  return lines;
};

/**
 * A one-page US Letter contract with 11 pt single-spaced body text and a two-party
 * signature block, like the Word contracts that showed the default field boxes
 * covering the neighbouring lines.
 */
export const createFieldSizeContractPdf = async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([CONTRACT_PAGE_WIDTH_PT, CONTRACT_PAGE_HEIGHT_PT]);

  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const bold = await pdf.embedFont(StandardFonts.TimesRomanBold);

  const textWidth = CONTRACT_PAGE_WIDTH_PT - MARGIN_PT * 2;
  const measure = (value: string) => font.widthOfTextAtSize(value, BODY_FONT_SIZE_PT);

  // Baselines are tracked from the top of the page and flipped when drawing.
  let baselineY = MARGIN_PT + 12;

  const draw = (text: string, x: number, y: number, isBold = false, size = BODY_FONT_SIZE_PT) => {
    page.drawText(text, {
      x,
      y: CONTRACT_PAGE_HEIGHT_PT - y,
      size,
      font: isBold ? bold : font,
      color: rgb(0, 0, 0),
    });
  };

  const title = 'SERVICES AGREEMENT';
  draw(title, (CONTRACT_PAGE_WIDTH_PT - bold.widthOfTextAtSize(title, 12)) / 2, baselineY, true, 12);
  baselineY += CONTRACT_LINE_PITCH_PT * 2;

  for (const paragraph of PARAGRAPHS) {
    for (const line of wrapText(paragraph, textWidth, measure)) {
      draw(line, MARGIN_PT, baselineY);
      baselineY += CONTRACT_LINE_PITCH_PT;
    }

    baselineY += CONTRACT_LINE_PITCH_PT;
  }

  baselineY += CONTRACT_LINE_PITCH_PT;

  const columns = [
    { party: 'NEWPORT CONSULTING', x: MARGIN_PT },
    { party: 'AKM GLOBAL', x: CONTRACT_PAGE_WIDTH_PT / 2 + 18 },
  ];

  const lines: Array<Record<SignatureBlockLabel, ContractLine>> = [];

  for (const column of columns) {
    draw(column.party, column.x, baselineY, true);

    const columnLines = {} as Record<SignatureBlockLabel, ContractLine>;
    const lineX = column.x + font.widthOfTextAtSize('Signature: ', BODY_FONT_SIZE_PT);
    const lineWidth = 170;
    const underscores = '_'.repeat(Math.floor(lineWidth / font.widthOfTextAtSize('_', BODY_FONT_SIZE_PT)));

    SIGNATURE_BLOCK_LABELS.forEach((label, index) => {
      const y = baselineY + CONTRACT_LINE_PITCH_PT * (index + 1);

      draw(label, column.x, y);
      draw(underscores, lineX, y);

      columnLines[label] = { lineX, baselineY: y, lineWidth };
    });

    lines.push(columnLines);
  }

  const bytes = await pdf.save();

  return { bytes: Buffer.from(bytes), lines };
};

/** A blank US Letter page, for measuring what a field draws without the contract's own ink. */
export const createBlankLetterPdf = async () => {
  const pdf = await PDFDocument.create();

  pdf.addPage([CONTRACT_PAGE_WIDTH_PT, CONTRACT_PAGE_HEIGHT_PT]);

  return Buffer.from(await pdf.save());
};
