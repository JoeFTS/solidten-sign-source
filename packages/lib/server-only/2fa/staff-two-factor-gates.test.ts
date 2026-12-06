import { refuseTwoFactorDisableMiddleware } from '@documenso/auth/server/lib/session/staff-two-factor-session';
import {
  adminProcedure,
  authenticatedProcedure,
  maybeAuthenticatedProcedure,
  procedure,
  router,
} from '@documenso/trpc/server/trpc';
import { Role } from '@prisma/client';
import { TRPCError } from '@trpc/server';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { logger } from '../../utils/logger';
import { TWO_FACTOR_DISABLE_NOT_ALLOWED_CODE } from './staff-two-factor-requirement';

/**
 * The real tRPC middlewares and the real auth middleware, run without a database: the session
 * and user are built here the way `validateSessionToken` returns them, with no in-person lock
 * (the only branch that would query).
 */

const FLAG = 'NEXT_PRIVATE_ST_REQUIRE_STAFF_2FA';

const testRouter = router({
  authenticated: authenticatedProcedure.query(({ ctx }) => ctx.user.id),
  admin: adminProcedure.query(({ ctx }) => ctx.user.id),
  maybe: maybeAuthenticatedProcedure.query(({ ctx }) => ctx.user?.id ?? null),
  open: procedure.query(({ ctx }) => ctx.user?.id ?? null),
});

const createCtx = ({ twoFactorEnabled }: { twoFactorEnabled: boolean }) => {
  const now = new Date();

  return {
    session: {
      id: 'session-id',
      sessionToken: 'session-id',
      userId: 7,
      createdAt: now,
      updatedAt: now,
      expiresAt: new Date(now.getTime() + 60_000),
      ipAddress: null,
      userAgent: null,
      isEmbed: false,
      stInPersonSessionId: null,
    },
    user: {
      id: 7,
      name: 'Staff',
      email: 'staff@example.com',
      emailVerified: now,
      avatarImageId: null,
      twoFactorEnabled,
      roles: [Role.USER, Role.ADMIN],
      signature: null,
      disabled: false,
    },
    teamId: undefined,
    req: new Request('http://localhost/api/trpc/test'),
    res: new Response(),
    metadata: { requestMetadata: { ipAddress: undefined, userAgent: undefined }, source: 'app' as const, auth: null },
    logger,
  };
};

const catchAsync = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    return err;
  }

  return null;
};

describe('staff two factor gates', () => {
  const original = process.env[FLAG];

  afterEach(() => {
    if (original === undefined) {
      delete process.env[FLAG];
    } else {
      process.env[FLAG] = original;
    }
  });

  describe('with the switch on', () => {
    beforeEach(() => {
      process.env[FLAG] = 'true';
    });

    it('refuses a held session on authenticated and admin procedures with FORBIDDEN', async () => {
      const caller = testRouter.createCaller(createCtx({ twoFactorEnabled: false }));

      for (const call of [() => caller.authenticated(), () => caller.admin()]) {
        const error = await catchAsync(call);

        expect(error).toBeInstanceOf(TRPCError);
        expect((error as TRPCError).code).toBe('FORBIDDEN');
        expect(AppError.parseError((error as TRPCError).cause).code).toBe(AppErrorCode.TWO_FACTOR_SETUP_REQUIRED);
      }
    });

    it('treats a held session as signed out on maybe-authenticated and public procedures', async () => {
      const caller = testRouter.createCaller(createCtx({ twoFactorEnabled: false }));

      await expect(caller.maybe()).resolves.toBeNull();
      await expect(caller.open()).resolves.toBeNull();
    });

    it('lets an enrolled session through everywhere', async () => {
      const caller = testRouter.createCaller(createCtx({ twoFactorEnabled: true }));

      await expect(caller.authenticated()).resolves.toBe(7);
      await expect(caller.admin()).resolves.toBe(7);
      await expect(caller.maybe()).resolves.toBe(7);
      await expect(caller.open()).resolves.toBe(7);
    });
  });

  it('with the switch off, a session without TOTP works as before', async () => {
    delete process.env[FLAG];

    const caller = testRouter.createCaller(createCtx({ twoFactorEnabled: false }));

    await expect(caller.authenticated()).resolves.toBe(7);
    await expect(caller.admin()).resolves.toBe(7);
    await expect(caller.maybe()).resolves.toBe(7);
    await expect(caller.open()).resolves.toBe(7);
  });

  it('the disable route refuses while the switch is on and passes when it is off', async () => {
    const app = new Hono()
      .use('/disable', refuseTwoFactorDisableMiddleware)
      .post('/disable', (c) => c.text('disabled'))
      .onError((err, c) => {
        const error = AppError.parseError(err);

        return c.json({ code: error.code }, 403);
      });

    process.env[FLAG] = 'true';

    const refused = await app.request('/disable', { method: 'POST' });

    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ code: TWO_FACTOR_DISABLE_NOT_ALLOWED_CODE });

    delete process.env[FLAG];

    const allowed = await app.request('/disable', { method: 'POST' });

    expect(await allowed.text()).toBe('disabled');
  });
});
