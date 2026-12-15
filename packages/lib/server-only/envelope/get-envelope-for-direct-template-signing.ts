import { prisma } from '@documenso/prisma';
import { DocumentStatus, EnvelopeType } from '@prisma/client';
import { match } from 'ts-pattern';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { DocumentAccessAuth, type TDocumentAuthMethods } from '../../types/document-auth';
import { resolveDirectTemplateStampMeta } from '../../utils/document';
import { extractDocumentAuthMethods } from '../../utils/document-auth';
import { getContentsMissingImages } from '../../utils/envelope-content';
import { getRecipientsWithMissingFields, isDirectLinkSignerMissing } from '../../utils/recipients';
import { assertTemplateActionAuthCopyAllowed } from '../auth/assert-action-auth-allowed';
import { extractFieldAutoInsertValues } from '../document/send-document';
import { getTeamSettings } from '../team/get-team-settings';
import { assertSenderNotDisabled } from '../user/assert-user-not-disabled';
import type { EnvelopeForSigningResponse } from './get-envelope-for-recipient-signing';
import { ZEnvelopeForSigningResponse } from './get-envelope-for-recipient-signing';

export type GetRecipientEnvelopeByTokenOptions = {
  token: string;
  userId?: number;
  accessAuth?: TDocumentAuthMethods;
};

/**
 * Get all the values and details for a direct template envelope that a recipient requires.
 *
 * Do not overexpose any information that the recipient should not have.
 */
export const getEnvelopeForDirectTemplateSigning = async ({
  token,
  userId,
  accessAuth,
}: GetRecipientEnvelopeByTokenOptions): Promise<EnvelopeForSigningResponse> => {
  if (!token) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Missing token',
    });
  }

  const envelope = await prisma.envelope.findFirst({
    where: {
      type: EnvelopeType.TEMPLATE,
      status: DocumentStatus.DRAFT,
      directLink: {
        enabled: true,
        token,
      },
    },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
        },
      },
      documentMeta: true,
      contents: true,
      recipients: {
        include: {
          fields: {
            include: {
              signature: true,
            },
          },
        },
        orderBy: {
          signingOrder: 'asc',
        },
      },
      envelopeItems: {
        include: {
          documentData: true,
        },
      },
      team: {
        select: {
          id: true,
          name: true,
          teamEmail: true,
          teamGlobalSettings: {
            select: {
              includeSigningCertificate: true,
            },
          },
        },
      },
      directLink: true,
    },
  });

  const recipient = (envelope?.recipients || []).find((r) => r.id === envelope?.directLink?.directTemplateRecipientId);

  if (!envelope) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Envelope not found',
    });
  }

  // Solid Ten Sign (P-2): a link whose signer was removed or made a viewer, approver or CC shows
  // the plain "not set up correctly" page, not a 404 or a "Mark as viewed" form.
  if (!recipient || isDirectLinkSignerMissing(envelope.directLink, envelope.recipients)) {
    throw new AppError(AppErrorCode.MISSING_SIGNATURE_FIELD, {
      message: 'The direct link signer is missing or is not a signer',
    });
  }

  if (envelope.envelopeItems.length === 0) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Envelope has no items',
    });
  }

  await assertSenderNotDisabled({ userId: envelope.userId });

  // Currently not using this since for direct templates "User" access means they just need to be
  // logged in.
  // const documentAccessValid = await isRecipientAuthorized({
  //   type: 'ACCESS',
  //   documentAuthOptions: envelope.authOptions,
  //   recipient,
  //   userId,
  //   authOptions: accessAuth,
  // });

  const { derivedRecipientAccessAuth } = extractDocumentAuthMethods({
    documentAuth: envelope.authOptions,
  });

  // Ensure typesafety when we add more options.
  const documentAccessValid = derivedRecipientAccessAuth.every((auth) =>
    match(auth)
      .with(DocumentAccessAuth.ACCOUNT, () => Boolean(userId))
      .with(DocumentAccessAuth.TWO_FACTOR_AUTH, () => true)
      .exhaustive(),
  );

  if (!documentAccessValid) {
    throw new AppError(AppErrorCode.UNAUTHORIZED, {
      message: 'Invalid access values',
    });
  }

  const recipientsWithMissingFields = getRecipientsWithMissingFields(
    envelope.recipients,
    envelope.recipients.flatMap((envelopeRecipient) => envelopeRecipient.fields),
  );

  if (recipientsWithMissingFields.length > 0) {
    throw new AppError(AppErrorCode.MISSING_SIGNATURE_FIELD, {
      message: 'One or more signers on this direct template are missing a signature field',
    });
  }

  // Solid Ten Sign (O-F2): a template whose "Require password" this server cannot honour is shown
  // as not set up correctly before the visitor fills anything in.
  try {
    assertTemplateActionAuthCopyAllowed(envelope);
  } catch {
    throw new AppError(AppErrorCode.MISSING_SIGNATURE_FIELD, {
      message: 'This direct template uses an action authentication this server cannot honour',
    });
  }

  // An image content with no image renders nothing, and creating the document
  // from this template would be rejected at the very end. It is reported here
  // so the signer is not sent through the whole document first.
  if (getContentsMissingImages(envelope.contents).length > 0) {
    throw new AppError('MISSING_CONTENT_IMAGE', {
      message: 'One or more image contents on this direct template have no image attached',
    });
  }

  const settings = await getTeamSettings({ teamId: envelope.teamId });

  const sender = settings.includeSenderDetails
    ? {
        email: envelope.user.email,
        name: envelope.user.name || '',
      }
    : {
        email: envelope.team.teamEmail?.email || '',
        name: envelope.team.name || '',
      };

  return ZEnvelopeForSigningResponse.parse({
    // Solid Ten Sign: the page previews the date, and describes its zone, with the zone and date
    // format the document will be stamped with (`createDocumentFromDirectTemplate` uses the same
    // helper). A template zone that is not set falls through to the team/organisation default.
    envelope: {
      ...envelope,
      documentMeta: {
        ...envelope.documentMeta,
        ...resolveDirectTemplateStampMeta(envelope.documentMeta, settings),
      },
    },
    recipient: {
      ...recipient,
      directToken: envelope.directLink?.token || '',
      fields: recipient.fields.map((field) => {
        const autoInsertValue = extractFieldAutoInsertValues(field, recipient);

        if (!autoInsertValue) {
          return field;
        }

        return {
          ...field,
          inserted: true,
          customText: autoInsertValue.customText,
        };
      }),
    },
    recipientSignature: null,
    isRecipientsTurn: true,
    isCompleted: false,
    isRejected: false,
    isExpired: false,
    sender,
    settings: {
      includeSenderDetails: settings.includeSenderDetails,
      brandingEnabled: settings.brandingEnabled,
      brandingLogo: settings.brandingLogo,
    },
  } satisfies EnvelopeForSigningResponse);
};
