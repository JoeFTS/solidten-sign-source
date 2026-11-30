import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Solid Ten Sign (A2-6): a new code (which anyone with the link can request)
 * must not give a guesser a fresh set of guesses without end.
 *
 * The database is a small in-memory stand-in for the two tables the lockout uses.
 */
const db = vi.hoisted(() => ({
  attempts: 0,
  rateLimit: new Map<string, number>(),
  auditLogs: [] as Array<{ type: string; data: unknown }>,
  validCode: '123456',
}));

const rowKey = (where: { key: string; action: string; bucket: Date }) =>
  `${where.action}|${where.key}|${where.bucket.getTime()}`;

vi.mock('@documenso/prisma', () => ({
  prisma: {
    recipient: {
      updateMany: async ({
        where,
        data,
      }: {
        where: { accessCodeFailedAttempts: number | { lt: number } };
        data: { accessCodeFailedAttempts: number | { increment: number } };
      }) => {
        const cond = where.accessCodeFailedAttempts;
        const matches = typeof cond === 'number' ? db.attempts === cond : db.attempts < cond.lt;

        if (!matches) {
          return { count: 0 };
        }

        const next = data.accessCodeFailedAttempts;
        db.attempts = typeof next === 'number' ? next : db.attempts + next.increment;

        return { count: 1 };
      },
      update: async ({ data }: { data: { accessCodeFailedAttempts: number } }) => {
        db.attempts = data.accessCodeFailedAttempts;
      },
    },
    rateLimit: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key_action_bucket: { key: string; action: string; bucket: Date } };
        create: { count: number };
        update: { count: { increment: number } };
      }) => {
        const k = rowKey(where.key_action_bucket);
        const current = db.rateLimit.get(k);
        const count = current === undefined ? create.count : current + update.count.increment;
        db.rateLimit.set(k, count);

        return { count };
      },
      update: async ({
        where,
        data,
      }: {
        where: { key_action_bucket: { key: string; action: string; bucket: Date } };
        data: { count: { decrement: number } };
      }) => {
        const k = rowKey(where.key_action_bucket);
        db.rateLimit.set(k, (db.rateLimit.get(k) ?? 0) - data.count.decrement);
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { key: string; action: string; bucket: Date; count: { gte: number } };
        data: { count: { decrement: number } };
      }) => {
        const k = rowKey(where);
        const current = db.rateLimit.get(k) ?? 0;

        if (current >= where.count.gte) {
          db.rateLimit.set(k, current - data.count.decrement);
        }
      },
      findUnique: async ({
        where,
      }: {
        where: { key_action_bucket: { key: string; action: string; bucket: Date } };
      }) => {
        const count = db.rateLimit.get(rowKey(where.key_action_bucket));

        return count === undefined ? null : { count };
      },
      deleteMany: async ({ where }: { where: { key: string; bucket: Date; action: { in: string[] } } }) => {
        for (const action of where.action.in) {
          db.rateLimit.delete(rowKey({ key: where.key, action, bucket: where.bucket }));
        }
      },
    },
    documentAuditLog: {
      create: async ({ data }: { data: { type: string; data: unknown } }) => {
        db.auditLogs.push({ type: data.type, data: data.data });
      },
    },
  },
}));

vi.mock('./validate-2fa-token-from-email', () => ({
  validateTwoFactorTokenFromEmail: async ({ code }: { code: string }) => code === db.validCode,
}));

const { getEmailAccessCodeDailyLockedMessage } = await import('./constants');

const {
  clearEmailAccessCodeDailyBlock,
  checkEmailAccessCodeWithLimit,
  resetEmailAccessCodeAttempts,
  EMAIL_ACCESS_CODE_DAILY_MAX_WRONG,
  EMAIL_ACCESS_CODE_MAX_ATTEMPTS,
} = await import('./email-access-code-lockout');

const recipient = { id: 7, envelopeId: 'envelope_1', email: 'signer@example.com', name: 'Signer' };

const check = async (code: string) => checkEmailAccessCodeWithLimit({ recipient, code });

const isRefused = async (code: string) =>
  check(code).then(
    () => false,
    () => true,
  );

describe('emailed access code lockout (A2-6)', () => {
  beforeEach(() => {
    db.attempts = 0;
    db.rateLimit.clear();
    db.auditLogs.length = 0;
  });

  it('keeps counting wrong codes across new codes, up to the daily limit', async () => {
    let wrongChecked = 0;

    // A guesser asks for a new code after every five wrong guesses.
    for (let round = 0; round < 10; round++) {
      await resetEmailAccessCodeAttempts(recipient.id);

      for (let i = 0; i < EMAIL_ACCESS_CODE_MAX_ATTEMPTS; i++) {
        if (!(await isRefused('000000'))) {
          wrongChecked++;
        }
      }
    }

    expect(wrongChecked).toBe(EMAIL_ACCESS_CODE_DAILY_MAX_WRONG);

    // A new code does not open the check again today.
    await resetEmailAccessCodeAttempts(recipient.id);
    await expect(check('000000')).rejects.toMatchObject({ statusCode: 429 });

    // The sender sees the daily lock in the audit log, once.
    const dailyLocks = db.auditLogs.filter(
      (log) =>
        log.type === 'DOCUMENT_ACCESS_AUTH_2FA_LOCKED' &&
        (log.data as { failedAttempts: number }).failedAttempts === EMAIL_ACCESS_CODE_DAILY_MAX_WRONG,
    );
    expect(dailyLocks).toHaveLength(1);
  });

  it('does not count right codes or refused checks against the daily limit', async () => {
    for (let i = 0; i < EMAIL_ACCESS_CODE_DAILY_MAX_WRONG * 2; i++) {
      expect(await check(db.validCode)).toBe(true);
    }

    // Per-code lock reached: the refused checks take nothing from the day.
    for (let i = 0; i < EMAIL_ACCESS_CODE_MAX_ATTEMPTS + 3; i++) {
      await isRefused('000000');
    }

    await resetEmailAccessCodeAttempts(recipient.id);
    expect(await check(db.validCode)).toBe(true);

    let wrongChecked = EMAIL_ACCESS_CODE_MAX_ATTEMPTS;

    for (let round = 0; round < 5; round++) {
      await resetEmailAccessCodeAttempts(recipient.id);

      for (let i = 0; i < EMAIL_ACCESS_CODE_MAX_ATTEMPTS; i++) {
        if (!(await isRefused('000000'))) {
          wrongChecked++;
        }
      }
    }

    expect(wrongChecked).toBe(EMAIL_ACCESS_CODE_DAILY_MAX_WRONG);
  });

  it('says when the block ends and sends Retry-After', async () => {
    for (let round = 0; round < 4; round++) {
      await resetEmailAccessCodeAttempts(recipient.id);

      for (let i = 0; i < EMAIL_ACCESS_CODE_MAX_ATTEMPTS; i++) {
        await isRefused('000000');
      }
    }

    await resetEmailAccessCodeAttempts(recipient.id);

    const error = await check(db.validCode).then(
      () => null,
      (err: { message: string; headers?: Record<string, string> }) => err,
    );

    expect(error?.message).toMatch(/^Too many wrong codes today\. Try again in \d+ (hours?|minutes?),/);
    expect(error?.message).not.toContain('tomorrow');
    expect(Number(error?.headers?.['Retry-After'])).toBeGreaterThan(0);
    expect(Number(error?.headers?.['Retry-After'])).toBeLessThanOrEqual(24 * 60 * 60);
  });

  it('lets the sender clear the block by sending again, with an audit entry', async () => {
    for (let round = 0; round < 4; round++) {
      await resetEmailAccessCodeAttempts(recipient.id);

      for (let i = 0; i < EMAIL_ACCESS_CODE_MAX_ATTEMPTS; i++) {
        await isRefused('000000');
      }
    }

    await resetEmailAccessCodeAttempts(recipient.id);
    await expect(check(db.validCode)).rejects.toMatchObject({ statusCode: 429 });

    const requestMetadata = {
      requestMetadata: { ipAddress: '127.0.0.1', userAgent: 'test' },
      source: 'app' as const,
      auth: 'session' as const,
      auditUser: { id: 1, email: 'sender@example.com', name: 'Sender' },
    };

    expect(await clearEmailAccessCodeDailyBlock({ recipient, requestMetadata })).toBe(
      EMAIL_ACCESS_CODE_DAILY_MAX_WRONG,
    );

    // The signer gets in again with the right code.
    await resetEmailAccessCodeAttempts(recipient.id);
    expect(await check(db.validCode)).toBe(true);

    const unlocks = db.auditLogs.filter((log) => log.type === 'DOCUMENT_ACCESS_AUTH_2FA_UNLOCKED');
    expect(unlocks).toHaveLength(1);
    expect(unlocks[0].data).toMatchObject({ recipientId: recipient.id, clearedAttempts: 20 });

    // Nothing to clear: no entry.
    expect(await clearEmailAccessCodeDailyBlock({ recipient, requestMetadata })).toBe(0);
    expect(db.auditLogs.filter((log) => log.type === 'DOCUMENT_ACCESS_AUTH_2FA_UNLOCKED')).toHaveLength(1);
  });
});

describe('daily lock message (A2-6)', () => {
  it('states the time left as a span', () => {
    const reset = new Date('2026-11-25T00:00:00Z');

    expect(getEmailAccessCodeDailyLockedMessage(reset, Date.parse('2026-11-24T16:30:00Z'))).toContain(
      'Try again in 8 hours',
    );
    expect(getEmailAccessCodeDailyLockedMessage(reset, Date.parse('2026-11-24T23:00:00Z'))).toContain(
      'Try again in 1 hour,',
    );
    expect(getEmailAccessCodeDailyLockedMessage(reset, Date.parse('2026-11-24T23:50:00Z'))).toContain(
      'Try again in 10 minutes',
    );
  });
});
