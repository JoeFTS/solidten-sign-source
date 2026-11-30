/**
 * Solid Ten Sign (A2-33): the public-form wrong-code lockout takes the attempt
 * BEFORE the code is checked, in one atomic statement.
 *
 * It used to read the wrong-code count, check the code, then write the count.
 * One batched request or parallel requests all read the same old count, so many
 * more than five codes were checked and a right one among them was accepted.
 * Now each check first adds one to the counter (an upsert that increments) and
 * goes ahead only when the new count is within the limit; otherwise it gives the
 * unit back and is refused. A right code, or a code refused as already used,
 * gives its unit back, so only wrong codes stay counted.
 */
import { prisma } from '@documenso/prisma';
import { Prisma } from '@prisma/client';

export type WrongCodeKey = { key: string; action: string; bucket: Date };

/**
 * Take one check from the budget. Returns false (and takes nothing) when the
 * limit is already reached.
 */
const incrementWrongCodeRow = async (where: WrongCodeKey) =>
  await prisma.rateLimit.upsert({
    where: { key_action_bucket: where },
    create: { ...where, count: 1 },
    update: { count: { increment: 1 } },
  });

export const takeWrongCodeCheck = async (where: WrongCodeKey, max: number) => {
  // A2-33 review: when two checks create the first row at the same time, the loser gets a
  // unique-key error. The row exists then, so one more try increments it (no 500).
  const row = await incrementWrongCodeRow(where).catch(async (error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return await incrementWrongCodeRow(where);
    }

    throw error;
  });

  if (row.count > max) {
    await giveBackWrongCodeCheck(where);

    return { taken: false, count: max } as const;
  }

  return { taken: true, count: row.count } as const;
};

/** Give back a check that was not a wrong code. */
export const giveBackWrongCodeCheck = async (where: WrongCodeKey) => {
  await prisma.rateLimit.updateMany({
    where: { ...where, count: { gte: 1 } },
    data: { count: { decrement: 1 } },
  });
};
