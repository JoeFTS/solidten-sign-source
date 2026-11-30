import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { AppError, AppErrorCode } from '../../errors/app-error';
import {
  describeScheduledSendFailure,
  SCHEDULED_SEND_DATABASE_UNAVAILABLE_REASON,
  SCHEDULED_SEND_UNKNOWN_FAILURE_REASON,
} from './describe-send-failure';

const prismaText =
  '\nInvalid `prisma.envelope.update()` invocation:\n\nError occurred during query execution:\n' +
  'ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "23514", ' +
  'message: "new row for relation \\"Envelope\\" violates check constraint", severity: "ERROR" }) })';

describe('A2-40: a failed scheduled send gives a plain reason', () => {
  it('a Prisma error gives no database internals', () => {
    for (const error of [
      new Prisma.PrismaClientUnknownRequestError(prismaText, { clientVersion: '6' }),
      new Prisma.PrismaClientKnownRequestError(prismaText, { code: 'P2002', clientVersion: '6' }),
      AppError.parseError(new Prisma.PrismaClientKnownRequestError(prismaText, { code: 'P2010', clientVersion: '6' })),
    ]) {
      const reason = describeScheduledSendFailure(error);

      expect(reason).toBe(SCHEDULED_SEND_UNKNOWN_FAILURE_REASON);
      expect(reason).not.toMatch(/prisma|ConnectorError|PostgresError|Envelope/i);
    }
  });

  it('a database outage says so plainly', () => {
    expect(
      describeScheduledSendFailure(
        new Prisma.PrismaClientKnownRequestError("Can't reach database server", { code: 'P1001', clientVersion: '6' }),
      ),
    ).toBe(SCHEDULED_SEND_DATABASE_UNAVAILABLE_REASON);
  });

  it("the app's own refusal keeps its actionable message", () => {
    expect(
      describeScheduledSendFailure(
        new AppError(AppErrorCode.MISSING_SIGNATURE_FIELD, {
          message: 'Some signers have not been assigned a signature field.',
        }),
      ),
    ).toBe('Some signers have not been assigned a signature field.');
    expect(
      describeScheduledSendFailure(
        new AppError('RECIPIENT_LIMIT_EXCEEDED', { message: 'Too many', userMessage: 'Plain' }),
      ),
    ).toBe('Plain');
  });

  it('an unknown error gives a fixed message', () => {
    expect(describeScheduledSendFailure(new Error('ENOENT: /var/app/secret/path'))).toBe(
      SCHEDULED_SEND_UNKNOWN_FAILURE_REASON,
    );
  });
});
