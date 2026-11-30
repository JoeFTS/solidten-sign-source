import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { AppError } from './app-error';
import { isInputValidationError, isTransactionConflictError } from './database-error-kind';
import { isDatabaseUnavailableError, toPublicDatabaseError } from './database-errors';

/** What tRPC gives for an invalid enum value: the message echoes the caller's input (A2-21). */
const validationError = (received: string) => {
  const zodError = new ZodError([
    {
      code: 'invalid_enum_value',
      received,
      options: ['DOCUMENT', 'TEMPLATE'],
      path: ['source'],
      message: `Invalid enum value. Expected 'DOCUMENT' | 'TEMPLATE', received '${received}'`,
    },
  ]);

  return { name: 'TRPCError', code: 'BAD_REQUEST', message: zodError.message, cause: zodError };
};

describe('A2-21: database errors are judged by structure, not by caller text', () => {
  it('caller text that looks like an outage is not an outage', () => {
    for (const text of ['SQLSTATE 53100', 'SQLSTATE 57P01 No space left on device', 'SQLSTATE 08006 ECONNREFUSED']) {
      expect(isDatabaseUnavailableError(validationError(text))).toBe(false);
      expect(isDatabaseUnavailableError(new Error(text))).toBe(false);
      expect(isDatabaseUnavailableError(new AppError('INVALID_BODY', { message: text }))).toBe(false);
    }
  });

  it('caller text that looks like a deadlock is not a conflict', () => {
    expect(isTransactionConflictError(validationError('deadlock detected 40P01'))).toBe(false);
    expect(isTransactionConflictError(new Error('could not serialize access (SQLSTATE 40001)'))).toBe(false);
  });

  it('an input validation error is recognised and gets no database answer', () => {
    expect(isInputValidationError(validationError('SQLSTATE 53100'))).toBe(true);
    expect(isInputValidationError({ code: 'INTERNAL_SERVER_ERROR', cause: new Error('x') })).toBe(false);
    expect(toPublicDatabaseError(validationError('SQLSTATE 53100'))).toBeNull();
  });

  it('real database errors still count, also by SQLSTATE in code or meta.code', () => {
    expect(
      isDatabaseUnavailableError(
        new Prisma.PrismaClientUnknownRequestError('ConnectorError(... code: "53100" ...)', { clientVersion: '6' }),
      ),
    ).toBe(true);
    expect(
      isDatabaseUnavailableError(
        new Prisma.PrismaClientKnownRequestError('Raw query failed', {
          code: 'P2010',
          clientVersion: '6',
          meta: { code: '53100' },
        }),
      ),
    ).toBe(true);
    expect(isDatabaseUnavailableError(Object.assign(new Error('disk full'), { code: '53100' }))).toBe(true);
    expect(
      isTransactionConflictError(
        new Prisma.PrismaClientUnknownRequestError('deadlock detected', { clientVersion: '6' }),
      ),
    ).toBe(true);
  });
});

describe('A2-21 review: a Prisma error that echoes caller text is not an outage', () => {
  const outageText = 'Argument `title`: got "No space left on device SQLSTATE 53100"';

  it('a validation error that prints the caller value is not an outage', () => {
    const error = new Prisma.PrismaClientValidationError(outageText, { clientVersion: 'test' });
    expect(isDatabaseUnavailableError(error)).toBe(false);
  });

  it('a known request error is judged by its code, not its text', () => {
    const error = new Prisma.PrismaClientKnownRequestError(outageText, { code: 'P2002', clientVersion: 'test' });
    expect(isDatabaseUnavailableError(error)).toBe(false);
  });

  it('a raw query failure (P2010) and an unknown request error still count by their text', () => {
    const raw = new Prisma.PrismaClientKnownRequestError('Raw query failed. Code: `53100`. No space left on device', {
      code: 'P2010',
      clientVersion: 'test',
    });
    const unknown = new Prisma.PrismaClientUnknownRequestError('could not extend file: No space left on device', {
      clientVersion: 'test',
    });

    expect(isDatabaseUnavailableError(raw)).toBe(true);
    expect(isDatabaseUnavailableError(unknown)).toBe(true);
  });
});
