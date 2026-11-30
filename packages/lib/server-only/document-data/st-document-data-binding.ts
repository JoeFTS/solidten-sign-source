import { randomBytes } from 'node:crypto';

import { prisma } from '@documenso/prisma';

import { DOCUMENSO_ENCRYPTION_KEY } from '../../constants/crypto';
import { AppError, AppErrorCode } from '../../errors/app-error';
import { getEnvelopeWhereInput } from '../envelope/get-envelope-by-id';
import {
  type DocumentDataUseMode,
  isUploadIdBoundToUser,
  mayUseDocumentData,
  mintBoundUploadId,
  UPLOAD_ID_RANDOM_BYTES,
} from './st-document-data-rules';

/**
 * Solid Ten Sign (A2-5, A2-7): a caller may name a stored PDF (`DocumentData`) by id only when it
 * may use that PDF.
 *
 * `DocumentData` has no owner column. So the upload route (`/api/files/upload-pdf`) gives each
 * upload an id that carries a keyed hash of the uploader's user id. A create path that receives a
 * caller-supplied id accepts it only when:
 *
 * - the row is not attached to any envelope, is not a kept copy of an old version, and its id was
 *   minted for this user by the upload route; or
 * - (copy only) the row belongs to an envelope that the caller may read in this team.
 *
 * Every other id, including the id of a deleted document or another team's file, is refused with
 * the same NOT_FOUND as a missing id.
 */

const uploadSecret = () => {
  if (!DOCUMENSO_ENCRYPTION_KEY) {
    throw new Error('NEXT_PRIVATE_ENCRYPTION_KEY is required to bind uploads to their uploader');
  }

  return DOCUMENSO_ENCRYPTION_KEY;
};

/** The id the upload route gives a new stored PDF of `userId`. */
export const mintUploadDocumentDataId = (userId: number) =>
  mintBoundUploadId(userId, uploadSecret(), randomBytes(UPLOAD_ID_RANDOM_BYTES).toString('hex'));

export type AssertCallerMayUseDocumentDataOptions = {
  documentDataId: string;
  userId: number;
  teamId?: number | null;
  mode: DocumentDataUseMode;
};

export const assertCallerMayUseDocumentData = async ({
  documentDataId,
  userId,
  teamId,
  mode,
}: AssertCallerMayUseDocumentDataOptions) => {
  const row = await prisma.documentData.findFirst({
    where: { id: documentDataId },
    select: {
      id: true,
      envelopeItem: { select: { envelopeId: true } },
    },
  });

  const detached = row ? (await prisma.detachedDocumentData.count({ where: { documentDataId: row.id } })) > 0 : false;

  let linkedEnvelopeReadable = false;

  if (row?.envelopeItem && mode === 'copy' && teamId) {
    const { envelopeWhereInput } = await getEnvelopeWhereInput({
      id: { type: 'envelopeId', id: row.envelopeItem.envelopeId },
      userId,
      teamId,
      type: null,
    }).catch(() => ({ envelopeWhereInput: null }));

    linkedEnvelopeReadable = envelopeWhereInput
      ? (await prisma.envelope.count({ where: envelopeWhereInput })) > 0
      : false;
  }

  const allowed = mayUseDocumentData(mode, {
    exists: Boolean(row),
    linked: Boolean(row?.envelopeItem),
    detached,
    boundToCaller: isUploadIdBoundToUser(documentDataId, userId, uploadSecret()),
    linkedEnvelopeReadable,
  });

  if (!allowed) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Document data not found',
    });
  }
};
