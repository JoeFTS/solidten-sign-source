import { IS_AI_FEATURES_CONFIGURED } from '@documenso/lib/constants/app';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { assertAgentMayEditEnvelope } from '@documenso/lib/server-only/agent-token/agent-guards';
import { sendAgentDraftReadyEmail } from '@documenso/lib/server-only/agent-token/send-agent-draft-ready-email';
import { detectFieldsFromEnvelope } from '@documenso/lib/server-only/ai/envelope/detect-fields';
import { createEnvelope } from '@documenso/lib/server-only/envelope/create-envelope';
import { setFieldsForDocument } from '@documenso/lib/server-only/field/set-fields-for-document';
import { setDocumentRecipients } from '@documenso/lib/server-only/recipient/set-document-recipients';
import { getTeamById } from '@documenso/lib/server-only/team/get-team';
import { createDocumentFromTemplate } from '@documenso/lib/server-only/template/create-document-from-template';
import { DOCUMENT_AUDIT_LOG_TYPE } from '@documenso/lib/types/document-audit-logs';
import { ZFieldMetaSchema } from '@documenso/lib/types/field-meta';
import { createDocumentAuditLogData } from '@documenso/lib/utils/document-audit-logs';
import { logger } from '@documenso/lib/utils/logger';
import { prisma } from '@documenso/prisma';
import { DocumentStatus, EnvelopeType, FieldType, RecipientRole } from '@prisma/client';
import { z } from 'zod';

import { type AgentContext, formatReviewUrl } from './agent-request';
import { defineTool } from './define-tool';
import { storeAgentPdf } from './pdf-upload';
import { describeDocument, loadDocument } from './tools-read';

/**
 * Solid Ten Sign: the tools that prepare a draft.
 *
 * None of them sends. This file must not import a function that sends, distributes, signs or
 * completes a document (`agent-tools.test.ts` checks the imports of the whole folder).
 */
const NEXT_STEP = 'The draft is not sent. Call request_send_approval so a person reviews it and presses Send.';

const ZEnvelopeId = z.string().min(1).max(100).describe('The id of the draft, for example "envelope_abc123".');
const ZEmail = z.string().email().max(254);
const ZPercent = z.number().min(0).max(100);

const loadDraft = async (ctx: AgentContext, envelopeId: string) => {
  const envelope = await loadDocument(ctx, envelopeId);

  assertAgentMayEditEnvelope(envelope);

  return envelope;
};

const describeDraft = async (ctx: AgentContext, envelopeId: string) => {
  const envelope = await loadDocument(ctx, envelopeId);

  // Every create path of this file must leave a draft. If one ever does not, say so loudly.
  if (envelope.status !== DocumentStatus.DRAFT) {
    throw new Error(`Agent draft ${envelope.id} is ${envelope.status}, expected DRAFT`);
  }

  return describeDocument(ctx, envelope);
};

const draftFromTemplate = defineTool({
  name: 'draft_from_template',
  description:
    'Creates a draft document from a template. Give a name and an email for each recipient slot of the template (ids from list_templates). The draft is never sent by this tool.',
  inputSchema: {
    templateId: z.string().min(1).max(100).describe('The template id from list_templates.'),
    recipients: z
      .array(
        z.object({
          id: z.number().int().describe('The id of the recipient slot in the template.'),
          email: ZEmail,
          name: z.string().max(255).optional(),
        }),
      )
      .max(50)
      .default([])
      .describe('Who takes each recipient slot of the template.'),
    title: z.string().min(1).max(255).optional().describe('A title for the draft. Default: the template title.'),
    externalId: z.string().max(255).optional().describe('Your own reference for this document.'),
  },
  run: async ({ templateId, recipients, title, externalId }, ctx) => {
    const created = await createDocumentFromTemplate({
      id: { type: 'envelopeId', id: templateId },
      userId: ctx.agent.user.id,
      teamId: ctx.agent.teamId,
      recipients,
      externalId,
      override: title ? { title } : undefined,
      requestMetadata: ctx.requestMetadata,
    });

    return { draft: await describeDraft(ctx, created.id), nextStep: NEXT_STEP };
  },
});

const ZDraftRecipient = z.object({
  email: ZEmail,
  name: z.string().min(1).max(255),
  role: z.nativeEnum(RecipientRole).default(RecipientRole.SIGNER),
  signingOrder: z.number().int().min(1).optional(),
});

/** Field detection is extra. A draft is made without it when it is off, not set up, or fails. */
const tryDetectFields = async (ctx: AgentContext, envelopeId: string) => {
  if (!IS_AI_FEATURES_CONFIGURED()) {
    return { status: 'not_configured' as const, fieldsAdded: 0 };
  }

  const team = await getTeamById({ userId: ctx.agent.user.id, teamId: ctx.agent.teamId });

  if (!team.derivedSettings.aiFeaturesEnabled) {
    return { status: 'turned_off_for_team' as const, fieldsAdded: 0 };
  }

  try {
    const detected = await detectFieldsFromEnvelope({
      envelopeId,
      userId: ctx.agent.user.id,
      teamId: ctx.agent.teamId,
    });

    if (detected.length === 0) {
      return { status: 'no_fields_found' as const, fieldsAdded: 0 };
    }

    await setFieldsForDocument({
      userId: ctx.agent.user.id,
      teamId: ctx.agent.teamId,
      id: { type: 'envelopeId', id: envelopeId },
      fields: detected.map((field) => ({
        envelopeItemId: field.envelopeItemId,
        recipientId: field.recipientId,
        type: field.type,
        pageNumber: field.pageNumber,
        pageX: field.positionX,
        pageY: field.positionY,
        pageWidth: field.width,
        pageHeight: field.height,
      })),
      requestMetadata: ctx.requestMetadata,
    });

    return { status: 'detected' as const, fieldsAdded: detected.length };
  } catch (error) {
    logger.warn({ msg: 'Agent draft: field detection failed', envelopeId, error });

    return { status: 'failed' as const, fieldsAdded: 0 };
  }
};

const draftFromPdf = defineTool({
  name: 'draft_from_pdf',
  description:
    'Creates a draft document from a PDF. First upload the PDF: HTTP POST the file bytes to /api/mcp/upload with the same Authorization header and Content-Type application/pdf; the answer has an uploadId. For a small PDF you can send pdfBase64 instead. When field detection is set up on the server it places fields; when it is not, the draft is made without fields and you place them with set_recipients_and_fields. The draft is never sent by this tool.',
  inputSchema: {
    title: z.string().min(1).max(255).describe('The title of the document.'),
    uploadId: z.string().min(1).max(200).optional().describe('The uploadId from POST /api/mcp/upload.'),
    pdfBase64: z.string().max(4_000_000).optional().describe('The PDF as base64. Only for files under 3 MB.'),
    fileName: z.string().max(200).optional().describe('File name for pdfBase64. Default: the title.'),
    recipients: z.array(ZDraftRecipient).max(50).default([]).describe('The recipients of the document.'),
    detectFields: z.boolean().default(true).describe('Place fields with field detection when the server has it.'),
  },
  run: async ({ title, uploadId, pdfBase64, fileName, recipients, detectFields }, ctx) => {
    if ((uploadId === undefined) === (pdfBase64 === undefined)) {
      throw new AppError(AppErrorCode.INVALID_BODY, {
        message: 'Give exactly one of uploadId or pdfBase64.',
        statusCode: 400,
      });
    }

    const documentDataId =
      uploadId ?? (await storeAgentPdf(ctx, Buffer.from(pdfBase64 ?? '', 'base64'), fileName ?? title)).uploadId;

    const created = await createEnvelope({
      userId: ctx.agent.user.id,
      teamId: ctx.agent.teamId,
      internalVersion: 2,
      // The id came from the request: it must be an unattached upload of this agent's person.
      documentDataFromCaller: true,
      data: {
        type: EnvelopeType.DOCUMENT,
        title,
        envelopeItems: [{ documentDataId, title: fileName ?? title }],
        recipients,
      },
      requestMetadata: ctx.requestMetadata,
    });

    const fieldDetection = detectFields
      ? await tryDetectFields(ctx, created.id)
      : { status: 'not_requested' as const, fieldsAdded: 0 };

    return { draft: await describeDraft(ctx, created.id), fieldDetection, nextStep: NEXT_STEP };
  },
});

const setRecipientsAndFields = defineTool({
  name: 'set_recipients_and_fields',
  description:
    'Replaces the recipient list and/or the field list of a DRAFT. A list you give replaces the whole list; a list you leave out stays as it is. Positions and sizes are percent of the page (0 to 100), from the top left corner. Each signer needs at least one SIGNATURE field. Refused when the document is not a draft.',
  inputSchema: {
    envelopeId: ZEnvelopeId,
    recipients: z.array(ZDraftRecipient).max(50).optional().describe('The complete new recipient list.'),
    fields: z
      .array(
        z.object({
          recipientEmail: ZEmail.describe('The recipient who fills this field.'),
          type: z.nativeEnum(FieldType),
          page: z.number().int().min(1).describe('Page number, from 1.'),
          positionX: ZPercent,
          positionY: ZPercent,
          width: ZPercent,
          height: ZPercent,
          envelopeItemId: z.string().max(100).optional().describe('Which PDF of the document. Default: the first.'),
          fieldMeta: ZFieldMetaSchema.optional().describe('Settings of the field (label, required, options).'),
        }),
      )
      .max(500)
      .optional()
      .describe('The complete new field list.'),
  },
  run: async ({ envelopeId, recipients, fields }, ctx) => {
    let draft = await loadDraft(ctx, envelopeId);

    const id = { type: 'envelopeId', id: draft.id } as const;

    if (recipients) {
      await setDocumentRecipients({
        userId: ctx.agent.user.id,
        teamId: ctx.agent.teamId,
        id,
        // A recipient that stays (same email) keeps its id, so its fields stay attached.
        recipients: recipients.map((recipient) => ({
          ...recipient,
          id: draft.recipients.find((existing) => existing.email.toLowerCase() === recipient.email.toLowerCase())?.id,
        })),
        requestMetadata: ctx.requestMetadata,
      });

      draft = await loadDraft(ctx, envelopeId);
    }

    if (fields) {
      const firstItem = draft.envelopeItems[0];

      await setFieldsForDocument({
        userId: ctx.agent.user.id,
        teamId: ctx.agent.teamId,
        id,
        fields: fields.map((field) => {
          const recipient = draft.recipients.find(
            (existing) => existing.email.toLowerCase() === field.recipientEmail.toLowerCase(),
          );

          if (!recipient) {
            throw new AppError(AppErrorCode.INVALID_BODY, {
              message: `No recipient of this draft has the email ${field.recipientEmail}. Set the recipients first.`,
              statusCode: 400,
            });
          }

          const envelopeItemId = field.envelopeItemId ?? firstItem?.id;

          if (!envelopeItemId || !draft.envelopeItems.some((item) => item.id === envelopeItemId)) {
            throw new AppError(AppErrorCode.INVALID_BODY, {
              message: 'envelopeItemId is not a PDF of this draft. See "documents" in get_status.',
              statusCode: 400,
            });
          }

          return {
            envelopeItemId,
            recipientId: recipient.id,
            type: field.type,
            pageNumber: field.page,
            pageX: field.positionX,
            pageY: field.positionY,
            pageWidth: field.width,
            pageHeight: field.height,
            fieldMeta: field.fieldMeta,
          };
        }),
        requestMetadata: ctx.requestMetadata,
      });
    }

    return { draft: await describeDraft(ctx, envelopeId), nextStep: NEXT_STEP };
  },
});

const APPROVAL_EMAIL_INTERVAL_MS = 60 * 60 * 1000;

const requestSendApproval = defineTool({
  name: 'request_send_approval',
  description:
    'Asks a person to review a DRAFT and send it. Returns the review link and emails the person behind this agent (at most one email per draft per hour). This is the only way a draft gets sent: an agent cannot send or sign.',
  inputSchema: {
    envelopeId: ZEnvelopeId,
    note: z.string().max(500).optional().describe('A short note for the reviewer, for example what to check.'),
  },
  run: async ({ envelopeId, note }, ctx) => {
    const draft = await loadDraft(ctx, envelopeId);
    const reviewUrl = formatReviewUrl(ctx, draft.id);

    const recentRequest = await prisma.documentAuditLog.findFirst({
      where: {
        envelopeId: draft.id,
        type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_AGENT_APPROVAL_REQUESTED,
        createdAt: { gt: new Date(Date.now() - APPROVAL_EMAIL_INTERVAL_MS) },
      },
      select: { id: true },
    });

    let notifiedEmail: string | null = null;
    let emailStatus: 'sent' | 'already_sent_this_hour' | 'email_turned_off' | 'failed' = 'already_sent_this_hour';

    if (!recentRequest) {
      try {
        const sent = await sendAgentDraftReadyEmail({
          teamId: ctx.agent.teamId,
          to: { name: ctx.agent.user.name, email: ctx.agent.user.email },
          documentName: draft.title,
          agentName: ctx.agent.agentName,
          note: note ?? null,
          documentLink: reviewUrl,
        });

        emailStatus = sent ? 'sent' : 'email_turned_off';
        notifiedEmail = sent ? ctx.agent.user.email : null;
      } catch (error) {
        logger.warn({ msg: 'Agent draft: review email failed', envelopeId: draft.id, error });
        emailStatus = 'failed';
      }

      await prisma.documentAuditLog.create({
        data: createDocumentAuditLogData({
          type: DOCUMENT_AUDIT_LOG_TYPE.DOCUMENT_AGENT_APPROVAL_REQUESTED,
          envelopeId: draft.id,
          data: {
            agentName: ctx.agent.agentName,
            agentTokenId: ctx.agent.agentTokenId,
            notifiedEmail,
          },
          metadata: ctx.requestMetadata,
        }),
      });
    }

    return {
      envelopeId: draft.id,
      status: draft.status,
      reviewUrl,
      reviewer: ctx.agent.user.email,
      emailStatus,
      nextStep: 'Give the review link to the person. They review the draft in Solid Ten Sign and press Send.',
    };
  },
});

export const DRAFT_TOOLS = [draftFromTemplate, draftFromPdf, setRecipientsAndFields, requestSendApproval];
