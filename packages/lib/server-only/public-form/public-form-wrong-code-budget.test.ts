import { describe, expect, it, vi } from 'vitest';

/**
 * Solid Ten Sign (A2-33): parallel or batched code checks cannot check more
 * than the limit. The stand-in table increments atomically, as Postgres does.
 */
const rows = vi.hoisted(() => new Map<string, number>());
const failNextUpsert = vi.hoisted(() => ({ value: false }));

const rowKey = (where: { key: string; action: string; bucket: Date }) =>
  `${where.action}|${where.key}|${where.bucket.getTime()}`;

// Yield between statements so parallel callers interleave, as they would on a database.
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

vi.mock('@documenso/prisma', () => ({
  prisma: {
    rateLimit: {
      upsert: async ({ where }: { where: { key_action_bucket: { key: string; action: string; bucket: Date } } }) => {
        await tick();
        const k = rowKey(where.key_action_bucket);

        // Another check created the row at the same moment (Postgres answers P2002).
        if (failNextUpsert.value) {
          failNextUpsert.value = false;
          rows.set(k, (rows.get(k) ?? 0) + 1);
          const { Prisma } = await import('@prisma/client');
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            code: 'P2002',
            clientVersion: 'test',
          });
        }

        const count = (rows.get(k) ?? 0) + 1;
        rows.set(k, count);

        return { count };
      },
      updateMany: async ({ where }: { where: { key: string; action: string; bucket: Date } }) => {
        await tick();
        const k = rowKey(where);
        const current = rows.get(k) ?? 0;

        if (current >= 1) {
          rows.set(k, current - 1);
        }
      },
    },
  },
}));

const { giveBackWrongCodeCheck, takeWrongCodeCheck } = await import('./public-form-wrong-code-budget');

const MAX = 5;

describe('public-form wrong-code budget (A2-33)', () => {
  it('lets at most five of 40 parallel wrong codes be checked', async () => {
    rows.clear();
    const where = { key: 'id:form-1:a@example.com', action: 'public-form.wrong-code', bucket: new Date(0) };

    let checked = 0;

    await Promise.all(
      Array.from({ length: 40 }, async () => {
        const attempt = await takeWrongCodeCheck(where, MAX);

        if (attempt.taken) {
          checked++;
          await tick();
        }
      }),
    );

    expect(checked).toBe(MAX);

    // Locked now: the right code is refused too, and refusals take nothing.
    expect((await takeWrongCodeCheck(where, MAX)).taken).toBe(false);
    expect(rows.get(rowKey(where))).toBe(MAX);
  });

  it('gives a right code its unit back', async () => {
    rows.clear();
    const where = { key: 'id:form-2:b@example.com', action: 'public-form.wrong-code', bucket: new Date(0) };

    for (let i = 0; i < 10; i++) {
      expect((await takeWrongCodeCheck(where, MAX)).taken).toBe(true);
      await giveBackWrongCodeCheck(where);
    }

    expect(rows.get(rowKey(where))).toBe(0);
  });

  it('counts a check that lost the race to create the first row, without an error (review note)', async () => {
    rows.clear();
    const where = { key: 'id:form-3:c@example.com', action: 'public-form.wrong-code', bucket: new Date(0) };

    failNextUpsert.value = true;

    const attempt = await takeWrongCodeCheck(where, MAX);

    expect(attempt).toEqual({ taken: true, count: 2 });
    expect(rows.get(rowKey(where))).toBe(2);
  });
});
