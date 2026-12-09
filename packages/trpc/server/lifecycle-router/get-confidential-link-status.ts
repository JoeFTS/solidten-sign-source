import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { getEnvelopeWhereInput } from '@documenso/lib/server-only/envelope/get-envelope-by-id';
import { hasOpenConfidentialLinkRequest } from '@documenso/lib/server-only/st-confidential-access/confidential-link-request';
import { getConfidentialLinkExpiresAt } from '@documenso/lib/server-only/st-confidential-access/recipient-link-state';
import { prisma } from '@documenso/prisma';
import { EnvelopeType } from '@prisma/client';
import { z } from 'zod';

import { authenticatedProcedure } from '../trpc';

/**
 * Solid Ten Sign: when a recipient's link to a completed confidential document ends, so the owner
 * knows when to press "Resend signed copy". Same access as the document page.
 */
export const getConfidentialLinkStatusRoute = authenticatedProcedure
  .input(z.object({ envelopeId: z.string(), recipientId: z.number() }))
  .output(z.object({ expiresAt: z.date().nullable(), isExpired: z.boolean(), hasOpenRequest: z.boolean() }))
  .query(async ({ input, ctx }) => {
    const { envelopeWhereInput } = await getEnvelopeWhereInput({
      id: { type: 'envelopeId', id: input.envelopeId },
      type: EnvelopeType.DOCUMENT,
      userId: ctx.user.id,
      teamId: ctx.teamId,
    });

    const envelope = await prisma.envelope.findFirst({
      where: { ...envelopeWhereInput, recipients: { some: { id: input.recipientId } } },
      select: { id: true, completedAt: true },
    });

    if (!envelope) {
      throw new AppError(AppErrorCode.NOT_FOUND, { message: 'Document not found' });
    }

    const expiresAt = await getConfidentialLinkExpiresAt({
      envelopeId: envelope.id,
      recipientId: input.recipientId,
      completedAt: envelope.completedAt,
    });

    return {
      expiresAt,
      isExpired: expiresAt !== null && expiresAt.getTime() <= Date.now(),
      hasOpenRequest: await hasOpenConfidentialLinkRequest(input.recipientId),
    };
  });
