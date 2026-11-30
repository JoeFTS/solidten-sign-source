import { EnvelopeType } from '@prisma/client';

/**
 * Solid Ten Sign (A2-44): which rule decides whether a recipient token may read an envelope's
 * files on the token file routes.
 *
 * - `direct-link`: the placeholder recipient of an enabled direct link (any visitor of the link).
 * - `refuse`: any other recipient of a template. A template has no real signers; its placeholder
 *   token must stop reading the template PDF once the direct link is turned off or deleted.
 * - `recipient`: a document recipient; the normal access check applies.
 */
export const getTemplateTokenAccessRule = ({
  envelopeType,
  directLink,
  recipientId,
}: {
  envelopeType: EnvelopeType;
  directLink: { enabled: boolean; directTemplateRecipientId: number | null } | null;
  recipientId: number;
}): 'direct-link' | 'refuse' | 'recipient' => {
  if (envelopeType !== EnvelopeType.TEMPLATE) {
    return 'recipient';
  }

  if (directLink?.enabled === true && directLink.directTemplateRecipientId === recipientId) {
    return 'direct-link';
  }

  return 'refuse';
};
