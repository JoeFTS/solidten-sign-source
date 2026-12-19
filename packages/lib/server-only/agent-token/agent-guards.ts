import { DocumentStatus, EnvelopeType } from '@prisma/client';

import { AppError } from '../../errors/app-error';
import { isTspEnvelope } from '../../types/signature-level';

export const AGENT_DRAFT_ONLY_CODE = 'AGENT_DRAFT_ONLY';
export const AGENT_NOT_SUPPORTED_CODE = 'AGENT_ENVELOPE_NOT_SUPPORTED';

type EnvelopeForAgentEdit = {
  type: EnvelopeType;
  status: DocumentStatus;
  internalVersion: number;
  signatureLevel: string;
};

/**
 * Solid Ten Sign: an agent changes a document only while it is a draft.
 *
 * After a person sends it, the document is evidence: an agent must not touch its recipients,
 * its fields or its content. Templates, version-1 envelopes and qualified-signature envelopes
 * are refused too.
 */
export const assertAgentMayEditEnvelope = (envelope: EnvelopeForAgentEdit) => {
  if (envelope.type !== EnvelopeType.DOCUMENT) {
    throw new AppError(AGENT_NOT_SUPPORTED_CODE, {
      message: 'An agent cannot change a template. Create a draft from the template and change the draft.',
      statusCode: 400,
    });
  }

  if (envelope.status !== DocumentStatus.DRAFT) {
    throw new AppError(AGENT_DRAFT_ONLY_CODE, {
      message: `This document is ${envelope.status}. An agent can change a document only while it is a DRAFT.`,
      statusCode: 400,
    });
  }

  if (envelope.internalVersion !== 2 || isTspEnvelope(envelope)) {
    throw new AppError(AGENT_NOT_SUPPORTED_CODE, {
      message: 'An agent cannot change this kind of document. A person must prepare it in Solid Ten Sign.',
      statusCode: 400,
    });
  }
};

/** A reminder or a cancel applies only to a document that is out for signature. */
export const assertEnvelopeIsOutForSignature = (envelope: { type: EnvelopeType; status: DocumentStatus }) => {
  if (envelope.type !== EnvelopeType.DOCUMENT || envelope.status !== DocumentStatus.PENDING) {
    throw new AppError('AGENT_NOT_PENDING', {
      message: `This document is ${envelope.status}. This action applies only to a document that is PENDING (sent and not completed).`,
      statusCode: 400,
    });
  }
};
