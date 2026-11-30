import { prisma } from '@documenso/prisma';
import { DocumentStatus, EnvelopeType } from '@prisma/client';
import { AppError } from '../../errors/app-error';
import { deletedAccountServiceAccount } from '../user/service-accounts/deleted-account';
import { HARD_DELETE_ENVELOPE_NOT_REMOVED, hardDeleteEnvelopeWithStoredRows } from './st-hard-delete-envelope';

export type OrphanEnvelopesOptions = {
  teamId: number;
};

export const orphanEnvelopes = async ({ teamId }: OrphanEnvelopesOptions) => {
  const serviceAccount = await deletedAccountServiceAccount();

  // Transfer all inflight and completed envelopes to the service account.
  await prisma.envelope.updateMany({
    where: {
      teamId,
      type: EnvelopeType.DOCUMENT,
      status: {
        in: [DocumentStatus.PENDING, DocumentStatus.REJECTED, DocumentStatus.COMPLETED],
      },
      deletedAt: null,
    },
    data: {
      userId: serviceAccount.id,
      teamId: serviceAccount.ownedOrganisations[0].teams[0].id,
      deletedAt: new Date(),
    },
  });

  // Transfer any remaining deleted envelopes to the service account.
  await prisma.envelope.updateMany({
    where: {
      teamId,
      type: EnvelopeType.DOCUMENT,
      status: {
        in: [DocumentStatus.PENDING, DocumentStatus.REJECTED, DocumentStatus.COMPLETED],
      },
    },
    data: {
      userId: serviceAccount.id,
      teamId: serviceAccount.ownedOrganisations[0].teams[0].id,
    },
  });

  // Then delete anything remaining across documents and templates.
  // Solid Ten Sign (A2-24, A2-25): one by one, so the stored PDFs, meta and audit rows go too.
  const remaining = await prisma.envelope.findMany({ where: { teamId }, select: { id: true } });

  for (const { id } of remaining) {
    try {
      await prisma.$transaction(
        async (tx) =>
          await hardDeleteEnvelopeWithStoredRows(
            tx,
            { envelopeId: id },
            async () => await tx.envelope.deleteMany({ where: { id, teamId } }),
          ),
      );
    } catch (err) {
      // The envelope left this team after the list was read (A2-25 review). It is no longer
      // ours to delete, and the helper rolled its transaction back, so skip it.
      if (err instanceof AppError && err.message === HARD_DELETE_ENVELOPE_NOT_REMOVED) {
        continue;
      }

      throw err;
    }
  }
};
