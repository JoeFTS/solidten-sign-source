import { DOCUMENT_AUDIT_LOG_TYPE } from '@documenso/lib/types/document-audit-logs';
import type { ApiRequestMetadata } from '@documenso/lib/universal/extract-request-metadata';
import { putPreparedPdfFileServerSide } from '@documenso/lib/universal/upload/put-file.server';
import { createDocumentAuditLogData } from '@documenso/lib/utils/document-audit-logs';
import { prisma } from '@documenso/prisma';
import { type Envelope, type EnvelopeContent, EnvelopeType, type Field, type Recipient } from '@prisma/client';

import { assertEnvelopeMutable } from '../envelope/assert-envelope-mutable';
import { assertContentCanBeChanged } from '../envelope-content/assert-content-can-be-changed';
import { assertFieldCountInTransaction } from '../field/field-count-limit';
import { convertPlaceholdersToFieldInputs } from '../pdf/auto-place-fields';
import { findRecipientByPlaceholder } from '../pdf/helpers';
import { prepareUploadedPdfIsolated } from '../pdf-child/isolated-pdf';

type UnsafeReplaceEnvelopeItemPdfOptions = {
  envelope: Pick<Envelope, 'id' | 'type' | 'status' | 'formValues'>;

  /**
   * Recipients used to resolve placeholder field assignments.
   * When provided and placeholders are found in the replacement PDF,
   * fields will be auto-created for matching recipients.
   */
  recipients: Recipient[];

  /**
   * The ID of the envelope item which we will be replacing the PDF for.
   */
  envelopeItemId: string;

  /**
   * The ID of the old document data we will be deleting.
   */
  oldDocumentDataId: string;

  /**
   * The data we will be replacing.
   */
  data: {
    title?: string;
    order?: number;
    file: File;
  };

  user: {
    id: number;
    name: string | null;
    email: string;
  };
  apiRequestMetadata: ApiRequestMetadata;
};

type UnsafeReplaceEnvelopeItemPdfResult = {
  updatedItem: {
    id: string;
    title: string;
    envelopeId: string;
    order: number;
    documentDataId: string;
  };

  /**
   * The full list of fields for the envelope after the replacement.
   *
   * Only returned when fields were created or deleted during the replacement,
   * otherwise `undefined`.
   */
  fields: Field[] | undefined;

  contents: EnvelopeContent[] | undefined;
};

export const UNSAFE_replaceEnvelopeItemPdf = async ({
  envelope,
  recipients,
  envelopeItemId,
  oldDocumentDataId,
  data,
  user,
  apiRequestMetadata,
}: UnsafeReplaceEnvelopeItemPdfOptions): Promise<UnsafeReplaceEnvelopeItemPdfResult> => {
  // Solid Ten (AUD-5): in the PDF child and the heavy-PDF queue at every size (isolated-pdf.ts).
  const { cleanedPdf, placeholders, pageCount } = await prepareUploadedPdfIsolated(
    Buffer.from(await data.file.arrayBuffer()),
    { flattenForm: envelope.type !== 'TEMPLATE', formValues: envelope.formValues },
  );

  // Upload the new PDF and get a new DocumentData record.
  const { documentData: newDocumentData, filePageCount } = await putPreparedPdfFileServerSide({
    name: data.file.name,
    pdf: cleanedPdf,
    pageCount,
  });

  let didFieldsChange = false;
  let didContentsChange = false;

  const updatedEnvelopeItem = await prisma.$transaction(async (tx) => {
    await assertContentCanBeChanged(envelope, tx);

    await assertEnvelopeMutable(envelope, tx);

    const updatedItem = await tx.envelopeItem.update({
      where: {
        id: envelopeItemId,
        envelopeId: envelope.id,
      },
      data: {
        documentDataId: newDocumentData.id,
        title: data.title,
        order: data.order,
      },
    });

    // Todo: Audit log if we're updating the title or order.

    // Delete fields that reference pages beyond the new PDF's page count.
    const { count: deletedFieldCount } = await tx.field.deleteMany({
      where: {
        envelopeId: envelope.id,
        envelopeItemId,
        page: {
          gt: filePageCount,
        },
      },
    });

    if (deletedFieldCount > 0) {
      didFieldsChange = true;
    }

    const itemContents = await tx.envelopeContent.findMany({
      where: {
        envelopeId: envelope.id,
        envelopeItemId,
      },
      select: {
        id: true,
        contentMeta: true,
      },
    });

    const outOfBoundsContents = itemContents.filter((content) => content.contentMeta.page > filePageCount);

    if (outOfBoundsContents.length > 0) {
      await tx.envelopeContent.deleteMany({
        where: {
          id: {
            in: outOfBoundsContents.map((content) => content.id),
          },
        },
      });

      if (envelope.type === EnvelopeType.DOCUMENT) {
        await tx.documentAuditLog.createMany({
          data: outOfBoundsContents.map((content) =>
            createDocumentAuditLogData({
              type: DOCUMENT_AUDIT_LOG_TYPE.CONTENT_DELETED,
              envelopeId: envelope.id,
              metadata: apiRequestMetadata,
              data: {
                contentId: content.id,
                contentType: content.contentMeta.type,
                envelopeItemId,
              },
            }),
          ),
        });
      }

      didContentsChange = true;
    }

    if (recipients.length > 0 && placeholders.length > 0) {
      const orderedRecipients = [...recipients].sort((a, b) => {
        const aOrder = a.signingOrder ?? Number.MAX_SAFE_INTEGER;
        const bOrder = b.signingOrder ?? Number.MAX_SAFE_INTEGER;

        if (aOrder !== bOrder) {
          return aOrder - bOrder;
        }

        return a.id - b.id;
      });

      const fieldsToCreate = convertPlaceholdersToFieldInputs(
        placeholders,
        (recipientPlaceholder, placeholder) =>
          findRecipientByPlaceholder(recipientPlaceholder, placeholder, orderedRecipients, orderedRecipients),
        updatedItem.id,
      );

      // Solid Ten Sign (A2-30 review): placeholder fields count toward the cap. The envelope row is
      // locked by assertContentCanBeChanged at the start of this transaction.
      await assertFieldCountInTransaction(tx, envelope.id, fieldsToCreate.length);

      if (fieldsToCreate.length > 0) {
        await tx.field.createMany({
          data: fieldsToCreate.map((field) => ({
            envelopeId: envelope.id,
            envelopeItemId: updatedItem.id,
            recipientId: field.recipientId,
            type: field.type,
            page: field.page,
            positionX: field.positionX,
            positionY: field.positionY,
            width: field.width,
            height: field.height,
            customText: '',
            inserted: false,
            fieldMeta: field.fieldMeta || undefined,
          })),
        });

        didFieldsChange = true;
      }
    }

    await tx.documentAuditLog.create({
      data: createDocumentAuditLogData({
        type: DOCUMENT_AUDIT_LOG_TYPE.ENVELOPE_ITEM_PDF_REPLACED,
        envelopeId: envelope.id,
        data: {
          envelopeItemId: updatedItem.id,
          envelopeItemTitle: updatedItem.title,
        },
        user: {
          name: user.name,
          email: user.email,
        },
        requestMetadata: apiRequestMetadata.requestMetadata,
      }),
    });

    return updatedItem;
  });

  // Delete the old DocumentData (now orphaned).
  await prisma.documentData.delete({
    where: {
      id: oldDocumentDataId,
    },
  });

  let fields: Field[] | undefined;

  if (didFieldsChange) {
    try {
      fields = await prisma.field.findMany({
        where: {
          envelopeId: envelope.id,
        },
      });
    } catch (err) {
      // Do nothing.
      console.error(err);
    }
  }

  let contents: EnvelopeContent[] | undefined;

  if (didContentsChange) {
    try {
      contents = await prisma.envelopeContent.findMany({
        where: {
          envelopeId: envelope.id,
        },
      });
    } catch (err) {
      console.error(err);
    }
  }

  return {
    updatedItem: updatedEnvelopeItem,
    fields,
    contents,
  };
};
