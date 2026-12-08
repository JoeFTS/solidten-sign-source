import { prisma } from '@documenso/prisma';
import { DocumentStatus } from '@prisma/client';

/**
 * Solid Ten Sign: the completed confidential documents that list `email` as a recipient, so a
 * signed-in user's recipient views (inbox, its count, search) can leave them out. Their title,
 * sender and recipients open only with the emailed code, like the file; staff see them through
 * their team's own document list.
 *
 * A positive match, then `notIn`: a `NOT` on a JSON path also drops every document whose settings
 * lack the key (SQL NULL), which is most of them.
 */
export const findConfidentialCompletedEnvelopeIds = async (email: string) => {
  const envelopes = await prisma.envelope.findMany({
    where: {
      status: DocumentStatus.COMPLETED,
      recipients: { some: { email } },
      documentMeta: { emailSettings: { path: ['completedCopyLinkOnly'], equals: true } },
    },
    select: { id: true },
  });

  return envelopes.map((envelope) => envelope.id);
};
