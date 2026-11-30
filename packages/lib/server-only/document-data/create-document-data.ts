import { prisma } from '@documenso/prisma';
import type { DocumentDataType } from '@prisma/client';

export type CreateDocumentDataOptions = {
  type: DocumentDataType;
  data: string;

  /**
   * The initial data that was used to create the document data.
   *
   * If not provided, the current data will be used.
   */
  initialData?: string;

  /** Solid Ten Sign (A2-5, A2-7): an id chosen by the caller, such as a bound upload id. */
  id?: string;
};

export const createDocumentData = async ({ type, data, initialData, id }: CreateDocumentDataOptions) => {
  return await prisma.documentData.create({
    data: {
      id,
      type,
      data,
      initialData: initialData || data,
    },
  });
};
