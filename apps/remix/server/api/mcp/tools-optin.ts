import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { assertEnvelopeIsOutForSignature } from '@documenso/lib/server-only/agent-token/agent-guards';
import { cancelDocument } from '@documenso/lib/server-only/document/cancel-document';
import { resendDocument } from '@documenso/lib/server-only/document/resend-document';
import { RecipientRole, SigningStatus } from '@prisma/client';
import { z } from 'zod';

import { defineTool } from './define-tool';
import { describeDocument, loadDocument } from './tools-read';

/**
 * Solid Ten Sign: the two tools a token has only when its owner turned them on.
 * Both act on a document a person already sent. Neither sends a draft.
 */
const ZEnvelopeId = z.string().min(1).max(100).describe('The id of the document, for example "envelope_abc123".');

const sendReminder = defineTool({
  name: 'send_reminder',
  description:
    'Sends the signing email again to recipients of a PENDING document who have not signed. Needs the "remind" permission. It cannot send a draft.',
  inputSchema: {
    envelopeId: ZEnvelopeId,
    recipientIds: z
      .array(z.number().int())
      .max(50)
      .optional()
      .describe('Remind only these recipients. Default: everyone who has not signed.'),
  },
  run: async ({ envelopeId, recipientIds }, ctx) => {
    const envelope = await loadDocument(ctx, envelopeId);

    assertEnvelopeIsOutForSignature(envelope);

    const waiting = envelope.recipients.filter(
      (recipient) => recipient.signingStatus === SigningStatus.NOT_SIGNED && recipient.role !== RecipientRole.CC,
    );

    const targets = recipientIds ? waiting.filter((recipient) => recipientIds.includes(recipient.id)) : waiting;

    if (targets.length === 0) {
      throw new AppError(AppErrorCode.INVALID_REQUEST, {
        message: 'No recipient of this document waits to sign.',
        statusCode: 400,
      });
    }

    await resendDocument({
      id: { type: 'envelopeId', id: envelope.id },
      userId: ctx.agent.user.id,
      teamId: ctx.agent.teamId,
      recipients: targets.map((recipient) => recipient.id),
      requestMetadata: ctx.requestMetadata,
    });

    return { envelopeId: envelope.id, reminded: targets.map((recipient) => recipient.email) };
  },
});

const cancelEnvelope = defineTool({
  name: 'cancel_envelope',
  description:
    'Cancels a PENDING document: recipients can no longer sign it, and they are told. This cannot be undone. Needs the "cancel" permission.',
  inputSchema: {
    envelopeId: ZEnvelopeId,
    reason: z.string().max(500).optional().describe('The reason, shown to the recipients.'),
  },
  run: async ({ envelopeId, reason }, ctx) => {
    const envelope = await loadDocument(ctx, envelopeId);

    assertEnvelopeIsOutForSignature(envelope);

    await cancelDocument({
      id: { type: 'envelopeId', id: envelope.id },
      userId: ctx.agent.user.id,
      teamId: ctx.agent.teamId,
      reason,
      requestMetadata: ctx.requestMetadata,
    });

    return { document: describeDocument(ctx, await loadDocument(ctx, envelope.id)) };
  },
});

export const OPT_IN_TOOLS = [sendReminder, cancelEnvelope];
