import { PDF_SIZE_A4_72PPI } from '@documenso/lib/constants/pdf';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { getEnvelopeWhereInput } from '@documenso/lib/server-only/envelope/get-envelope-by-id';
import { generateCertificatePdf } from '@documenso/lib/server-only/pdf/generate-certificate-pdf';
import { prisma } from '@documenso/prisma';
import { DocumentStatus, EnvelopeType } from '@prisma/client';
import contentDisposition from 'content-disposition';
import type { Context } from 'hono';

import type { HonoEnv } from '../../router';
import { handleEnvelopeItemFileRequest } from '../files/files.helpers';
import type { AgentContext } from './agent-request';

/**
 * Solid Ten Sign: the files behind `download_signed`.
 *
 * Only for a COMPLETED document the agent's person can see. The bytes go to the agent's HTTP
 * client as a file; they are never put into a tool result.
 */
const findCompletedEnvelope = async (ctx: AgentContext, envelopeId: string) => {
  const { envelopeWhereInput } = await getEnvelopeWhereInput({
    id: { type: 'envelopeId', id: envelopeId },
    type: EnvelopeType.DOCUMENT,
    userId: ctx.agent.user.id,
    teamId: ctx.agent.teamId,
  });

  const envelope = await prisma.envelope.findFirst({
    where: envelopeWhereInput,
    include: {
      recipients: true,
      fields: { include: { signature: true } },
      documentMeta: true,
      user: { select: { email: true, name: true } },
      envelopeItems: { include: { documentData: true } },
    },
  });

  if (!envelope) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Document not found', statusCode: 404 });
  }

  if (envelope.status !== DocumentStatus.COMPLETED) {
    throw new AppError('DOCUMENT_NOT_COMPLETE', {
      message: 'Signed files exist only for a COMPLETED document.',
      statusCode: 400,
    });
  }

  return envelope;
};

export const downloadSignedItem = async (c: Context<HonoEnv>, ctx: AgentContext, envelopeItemId: string) => {
  const item = await prisma.envelopeItem.findFirst({
    where: { id: envelopeItemId },
    select: { id: true, envelopeId: true },
  });

  if (!item) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Document not found', statusCode: 404 });
  }

  // The access check is the document's: team, visibility, owner.
  const envelope = await findCompletedEnvelope(ctx, item.envelopeId);
  const envelopeItem = envelope.envelopeItems.find((candidate) => candidate.id === item.id);

  if (!envelopeItem?.documentData) {
    throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Document not found', statusCode: 404 });
  }

  return await handleEnvelopeItemFileRequest({
    title: envelopeItem.title,
    documentData: envelopeItem.documentData,
    isDownload: true,
    context: c,
    version: 'signed',
    status: envelope.status,
  });
};

export const downloadCertificate = async (c: Context<HonoEnv>, ctx: AgentContext, envelopeId: string) => {
  const envelope = await findCompletedEnvelope(ctx, envelopeId);

  const certificatePdf = await generateCertificatePdf({
    envelope,
    recipients: envelope.recipients,
    fields: envelope.fields,
    language: envelope.documentMeta.language,
    envelopeOwner: { email: envelope.user.email, name: envelope.user.name || '' },
    pageWidth: PDF_SIZE_A4_72PPI.width,
    pageHeight: PDF_SIZE_A4_72PPI.height,
  });

  const bytes = await certificatePdf.save();

  c.header('Content-Type', 'application/pdf');
  c.header('Content-Disposition', contentDisposition(`${envelope.title.replace(/\.pdf$/i, '')}_certificate.pdf`));
  c.header('Cache-Control', 'no-cache, no-store, must-revalidate');

  return c.body(bytes);
};
