import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Solid Ten Sign (A2-33 review): the route-level case. `verifyPublicFormCode` must take the
 * wrong-code attempt before it checks the code, so parallel or batched checks (a tRPC batch of
 * 20 `verify` calls) check at most five codes. The helper has its own test; this one fails if a
 * later change checks the code before the attempt is taken.
 *
 * The database is a small in-memory stand-in that increments atomically, as Postgres does.
 */
const db = vi.hoisted(() => ({
  rows: new Map<string, number>(),
  codesChecked: 0,
  rightCode: '424242',
}));

const rowKey = (where: { key: string; action: string; bucket: Date }) =>
  `${where.action}|${where.key}|${where.bucket.getTime()}`;

// Yield between statements so parallel callers interleave, as they would on a database.
const tick = async () => await new Promise((resolve) => setTimeout(resolve, 0));

type RowWhere = { key: string; action: string; bucket: Date };

vi.mock('@documenso/prisma', () => ({
  prisma: {
    rateLimit: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key_action_bucket: RowWhere };
        create: { count: number };
        update: { count: { increment: number } };
      }) => {
        await tick();
        const k = rowKey(where.key_action_bucket);
        const current = db.rows.get(k);
        const count = current === undefined ? create.count : current + update.count.increment;
        db.rows.set(k, count);

        return { count };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: RowWhere & { count?: { gte: number } };
        data: { count: { decrement?: number; increment?: number } | number };
      }) => {
        await tick();
        const k = rowKey(where);
        const current = db.rows.get(k);

        if (current === undefined || (where.count && current < where.count.gte)) {
          return { count: 0 };
        }

        const next =
          typeof data.count === 'number'
            ? data.count
            : current - (data.count.decrement ?? 0) + (data.count.increment ?? 0);
        db.rows.set(k, next);

        return { count: 1 };
      },
      findUnique: async ({ where }: { where: { key_action_bucket: RowWhere } }) => {
        await tick();
        const count = db.rows.get(rowKey(where.key_action_bucket));

        return count === undefined ? null : { count };
      },
      create: async ({ data }: { data: RowWhere & { count: number } }) => {
        await tick();
        const k = rowKey(data);

        if (db.rows.has(k)) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }

        db.rows.set(k, data.count);

        return data;
      },
    },
  },
}));

// The code email is not part of this test.
vi.mock('../../client-only/providers/i18n-server', () => ({ getI18nInstance: async () => ({ _: String }) }));
vi.mock('../email/get-email-context', () => ({ getEmailContext: async () => ({}) }));
vi.mock('@documenso/email/templates/access-auth-2fa', () => ({ AccessAuth2FAEmailTemplate: () => null }));

vi.mock('./find-public-form', () => ({
  findPublicFormByToken: async () => ({ form: { id: 'form-1', requireVerifiedEmail: true } }),
  assertPublicFormOpen: () => undefined,
  getFormEmailIdentifier: (formId: string, email: string) => `${formId}:${email}`,
  getPublicFormKey: () => 'test-key',
}));

vi.mock('./public-form-rate-limits', () => ({
  publicFormCodeVerifyRateLimit: { check: async () => ({ isLimited: false, reset: new Date() }) },
  publicFormCodeRequestRateLimit: { check: async () => ({ isLimited: false, reset: new Date() }) },
}));

vi.mock('../../utils/public-form', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/public-form')>()),
  // Every call is one code checked. Only the right code of the current generation matches.
  findPublicFormCodeCounter: async ({ code, generation = 0 }: { code: string; generation?: number }) => {
    db.codesChecked++;
    await tick();

    return code === db.rightCode && generation === 0 ? 1 : null;
  },
  createPublicFormVerifiedProof: () => 'proof',
}));

const { verifyPublicFormCode } = await import('./public-form-code');

const verify = async (code: string) =>
  await verifyPublicFormCode({
    token: 'form-token',
    email: 'visitor@example.com',
    code,
    requestMetadata: { ipAddress: '203.0.113.9', userAgent: 'test' },
  }).then(
    () => 'accepted' as const,
    (error: { code?: string }) => error.code ?? 'error',
  );

describe('verifyPublicFormCode wrong-code lockout (A2-33 review)', () => {
  beforeEach(() => {
    db.rows.clear();
    db.codesChecked = 0;
  });

  it('checks at most five of 20 parallel codes, with the right code last', async () => {
    const codes = Array.from({ length: 20 }, (_, index) => (index === 19 ? db.rightCode : String(100000 + index)));

    const results = await Promise.all(codes.map(async (code) => await verify(code)));

    expect(db.codesChecked).toBeLessThanOrEqual(5);
    expect(results.filter((result) => result === 'PUBLIC_FORM_CODE_LOCKED').length).toBeGreaterThanOrEqual(15);
    // The right code came after five wrong ones: it is refused with the rest.
    expect(results[19]).toBe('PUBLIC_FORM_CODE_LOCKED');
  });

  it('accepts the right code, and does not count it as a wrong one', async () => {
    expect(await verify('111111')).toBe('PUBLIC_FORM_CODE_INVALID');
    expect(await verify(db.rightCode)).toBe('accepted');

    // Four more wrong codes are still checked (the right one gave its attempt back).
    for (let i = 0; i < 4; i++) {
      expect(await verify(String(200000 + i))).toBe('PUBLIC_FORM_CODE_INVALID');
    }

    expect(await verify('999999')).toBe('PUBLIC_FORM_CODE_LOCKED');
  });
});
