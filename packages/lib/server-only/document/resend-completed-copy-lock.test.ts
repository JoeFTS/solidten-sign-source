import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { isLockNotAvailableError } from './resend-completed-copy-lock';

describe('A2-36: a NOWAIT lock refusal is recognised', () => {
  it('by SQLSTATE in the code, in meta.code, or in the text of Prisma P2010', () => {
    expect(isLockNotAvailableError({ code: '55P03' })).toBe(true);
    expect(
      isLockNotAvailableError(
        new Prisma.PrismaClientKnownRequestError(
          'Raw query failed. Code: `55P03`. Message: `could not obtain lock on row in relation "Envelope"`',
          { code: 'P2010', clientVersion: '6', meta: { code: '55P03' } },
        ),
      ),
    ).toBe(true);
    expect(isLockNotAvailableError({ name: 'TRPCError', cause: { code: '55P03' } })).toBe(true);
  });

  it('other errors are not', () => {
    expect(isLockNotAvailableError(new Error('could not obtain lock'))).toBe(false);
    expect(isLockNotAvailableError({ code: 'P2010', message: 'syntax error' })).toBe(false);
    expect(isLockNotAvailableError(null)).toBe(false);
  });
});
