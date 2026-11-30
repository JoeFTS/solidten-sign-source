import type { Prisma } from '@prisma/client';
import { DocumentStatus, EnvelopeType } from '@prisma/client';

import { jobs } from '../../jobs/client';
import type { RequestMetadata } from '../../universal/extract-request-metadata';
import { mapSecondaryIdToDocumentId } from '../../utils/envelope';
import { getAwaitingSealReason } from '../envelope/envelope-transition-lock';

/**
 * Solid Ten Sign (audit 2, A2-34): removing the last pending signer, or turning them into a CC
 * or viewer-less role, can leave every remaining signer signed. Completion queues the seal; a
 * recipient change did not, so the document stayed PENDING with no seal job, and cancel and
 * delete refuse it as "being finalized".
 *
 * Call `isSealDueAfterRecipientChange` inside the locked transaction, after the change (and any
 * delete) is written. When it is true, call `queueSealAfterRecipientChange` after the
 * transaction commits, as completion does.
 */
export const isSealDueAfterRecipientChange = async (
  tx: Prisma.TransactionClient,
  envelope: { id: string; type: EnvelopeType; status: DocumentStatus },
) => {
  if (envelope.type !== EnvelopeType.DOCUMENT || envelope.status !== DocumentStatus.PENDING) {
    return false;
  }

  return (await getAwaitingSealReason(tx, envelope.id)) === 'ALL_SIGNED';
};

export const queueSealAfterRecipientChange = async ({
  envelope,
  requestMetadata,
}: {
  envelope: { secondaryId: string };
  requestMetadata?: RequestMetadata;
}) => {
  await jobs.triggerJob({
    name: 'internal.seal-document',
    payload: {
      documentId: mapSecondaryIdToDocumentId(envelope.secondaryId),
      requestMetadata,
    },
  });
};
