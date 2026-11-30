import { DocumentStatus, RecipientRole } from '@prisma/client';

/**
 * Solid Ten Sign (audit 2, A2-11): on a sent (PENDING) document a new email is a new person,
 * whatever the row's role. The link token must move with it: a CC row's token opens and
 * downloads the document, and the row can later be turned into a signer.
 *
 * Before this rule a CC row kept its token when it was re-addressed, so the old address kept a
 * working link, also after a later role change into SIGNER.
 */
export const isRecipientEmailHandover = ({
  status,
  previousEmail,
  newEmail,
}: {
  status: DocumentStatus;
  previousEmail: string;
  newEmail: string | undefined;
}) =>
  status === DocumentStatus.PENDING &&
  newEmail !== undefined &&
  previousEmail.trim().toLowerCase() !== newEmail.trim().toLowerCase();

/**
 * A CC was never asked to act, so the old address gets no "this request moved" notice.
 * The new address still gets what its role gets (a CC receives the finished copy).
 */
export const shouldNotifyPreviousOfHandover = (previousRole: RecipientRole) => previousRole !== RecipientRole.CC;
