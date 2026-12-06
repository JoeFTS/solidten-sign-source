import { DocumentStatus, ReadStatus, SigningStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  getOpenedRefusal,
  isHumanOpenSignal,
  isRetryableOpenReportError,
  type OpenedEligibilityInput,
} from './opened-by-signer';

const openable: OpenedEligibilityInput = {
  readStatus: ReadStatus.NOT_OPENED,
  signingStatus: SigningStatus.NOT_SIGNED,
  envelopeStatus: DocumentStatus.PENDING,
  isEnvelopeDeleted: false,
  isSenderDisabled: false,
  isExpired: false,
  isRecipientsTurn: true,
  isAccessSatisfied: true,
};

describe('isHumanOpenSignal', () => {
  it('counts a trusted input on a visible page', () => {
    expect(isHumanOpenSignal({ type: 'pointerdown', isTrusted: true }, 'visible')).toBe(true);
    expect(isHumanOpenSignal({ type: 'keydown', isTrusted: true }, 'visible')).toBe(true);
    expect(isHumanOpenSignal({ type: 'pointermove', isTrusted: true, movementX: 3, movementY: 0 }, 'visible')).toBe(
      true,
    );
  });

  it('refuses events a script or a background tab can produce', () => {
    expect(isHumanOpenSignal({ type: 'pointerdown', isTrusted: false }, 'visible')).toBe(false);
    expect(isHumanOpenSignal({ type: 'pointerdown', isTrusted: true }, 'hidden')).toBe(false);
    expect(isHumanOpenSignal({ type: 'scroll', isTrusted: true }, 'visible')).toBe(false);
    expect(isHumanOpenSignal({ type: 'pointermove', isTrusted: true, movementX: 0, movementY: 0 }, 'visible')).toBe(
      false,
    );
  });
});

describe('getOpenedRefusal', () => {
  it('allows a recipient the signing page would show the document to', () => {
    expect(getOpenedRefusal(openable)).toBeNull();
  });

  it('refuses each state in which the page would not show the document', () => {
    expect(getOpenedRefusal({ ...openable, isAccessSatisfied: false })).toBe('ACCESS_NOT_SATISFIED');
    expect(getOpenedRefusal({ ...openable, signingStatus: SigningStatus.REJECTED })).toBe('RECIPIENT_ACTIONED');
    expect(getOpenedRefusal({ ...openable, signingStatus: SigningStatus.SIGNED })).toBe('RECIPIENT_ACTIONED');
    expect(getOpenedRefusal({ ...openable, isExpired: true })).toBe('RECIPIENT_EXPIRED');
    expect(getOpenedRefusal({ ...openable, envelopeStatus: DocumentStatus.COMPLETED })).toBe('ENVELOPE_NOT_PENDING');
    expect(getOpenedRefusal({ ...openable, envelopeStatus: DocumentStatus.DRAFT })).toBe('ENVELOPE_NOT_PENDING');
    expect(getOpenedRefusal({ ...openable, isEnvelopeDeleted: true })).toBe('ENVELOPE_DELETED');
    expect(getOpenedRefusal({ ...openable, isSenderDisabled: true })).toBe('SENDER_DISABLED');
    expect(getOpenedRefusal({ ...openable, isRecipientsTurn: false })).toBe('NOT_RECIPIENTS_TURN');
  });

  it('tells a caller without access nothing more, even about an opened recipient', () => {
    expect(getOpenedRefusal({ ...openable, readStatus: ReadStatus.OPENED, isAccessSatisfied: false })).toBe(
      'ACCESS_NOT_SATISFIED',
    );
    expect(getOpenedRefusal({ ...openable, readStatus: ReadStatus.OPENED })).toBe('ALREADY_OPENED');
  });
});

describe('isRetryableOpenReportError', () => {
  it('retries a dropped network call, a busy server and a rate limit, never a refusal', () => {
    expect(isRetryableOpenReportError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isRetryableOpenReportError({ data: { httpStatus: 503 } })).toBe(true);
    expect(isRetryableOpenReportError({ data: { httpStatus: 429 } })).toBe(true);
    expect(isRetryableOpenReportError({ data: { httpStatus: 401 } })).toBe(false);
  });
});
