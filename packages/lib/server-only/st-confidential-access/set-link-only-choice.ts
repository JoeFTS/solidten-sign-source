import { prisma } from '@documenso/prisma';

import { ZDocumentEmailSettingsSchema } from '../../types/document-email';

/**
 * Solid Ten Sign: stores an explicit link-only choice on a newly created document, keeping its
 * other email settings exactly as creation made them. For API v1 "create document from template",
 * which reads no other email setting.
 */
export const setLinkOnlyChoice = async ({
  envelopeId,
  completedCopyLinkOnly,
}: {
  envelopeId: string;
  completedCopyLinkOnly: boolean | undefined;
}) => {
  if (completedCopyLinkOnly === undefined) {
    return;
  }

  const envelope = await prisma.envelope.findUniqueOrThrow({
    where: { id: envelopeId },
    select: { documentMeta: { select: { id: true, emailSettings: true } } },
  });

  // Creation always stores a complete, valid object, so this parse returns it unchanged.
  const stored = ZDocumentEmailSettingsSchema.parse(envelope.documentMeta.emailSettings ?? {});

  await prisma.documentMeta.update({
    where: { id: envelope.documentMeta.id },
    data: { emailSettings: { ...stored, completedCopyLinkOnly } },
  });
};
