import { APP_DOCUMENT_UPLOAD_SIZE_LIMIT } from '@documenso/lib/constants/app';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { mintUploadDocumentDataId } from '@documenso/lib/server-only/document-data/st-document-data-binding';
import { megabytesToBytes } from '@documenso/lib/universal/unit-convertions';
import { putNormalizedPdfFileServerSide } from '@documenso/lib/universal/upload/put-file.server';

import type { AgentContext } from './agent-request';

export const AGENT_PDF_MAX_BYTES = () => megabytesToBytes(APP_DOCUMENT_UPLOAD_SIZE_LIMIT);

const PDF_MAGIC = '%PDF-';

/**
 * Solid Ten Sign: stores a PDF an agent supplied, the same way the app stores an upload.
 *
 * The file is checked and normalised in the PDF child process. The id of the stored file is
 * bound to the person behind the agent, so only that person's agent can attach it to a draft.
 * The server never fetches a PDF from a URL for an agent: the agent sends the bytes.
 */
export const storeAgentPdf = async (ctx: AgentContext, bytes: Uint8Array, fileName: string) => {
  if (bytes.byteLength === 0 || bytes.byteLength > AGENT_PDF_MAX_BYTES()) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: `The PDF must be between 1 byte and ${APP_DOCUMENT_UPLOAD_SIZE_LIMIT} MB.`,
      statusCode: 400,
    });
  }

  if (Buffer.from(bytes.subarray(0, 1024)).toString('latin1').indexOf(PDF_MAGIC) === -1) {
    throw new AppError(AppErrorCode.INVALID_BODY, { message: 'The file is not a PDF.', statusCode: 400 });
  }

  const safeName = fileName.replace(/[^\w .()-]/g, '_').slice(0, 200) || 'document.pdf';

  const file = new File([Buffer.from(bytes)], safeName.endsWith('.pdf') ? safeName : `${safeName}.pdf`, {
    type: 'application/pdf',
  });

  const { documentData, filePageCount } = await putNormalizedPdfFileServerSide(file, {
    documentDataId: mintUploadDocumentDataId(ctx.agent.user.id),
  });

  return { uploadId: documentData.id, pages: filePageCount, fileName: file.name };
};
