import { getOptionalSessionUnlessHeld } from '@documenso/auth/server/lib/session/staff-two-factor-session';
import { shouldUseSecureCookies } from '@documenso/lib/constants/auth';
import { AppError } from '@documenso/lib/errors/app-error';
import { getInPersonLockId } from '@documenso/lib/server-only/in-person/in-person-lock';
import {
  getRetryAfterSeconds,
  TOO_MANY_REQUESTS_BODY,
} from '@documenso/lib/server-only/rate-limit/rate-limit-middleware';
import { getTokenRateLimitKey } from '@documenso/lib/server-only/rate-limit/token-rate-limit-key';
import {
  sendConfidentialAccessCode,
  verifyConfidentialAccessCode,
} from '@documenso/lib/server-only/st-confidential-access/confidential-access-code';
import { CONFIDENTIAL_ACCESS_GRANT_MINUTES } from '@documenso/lib/server-only/st-confidential-access/confidential-access-rules';
import {
  confidentialCodeDailySendRateLimit,
  confidentialCodeSendRateLimit,
  confidentialCodeVerifyRateLimit,
} from '@documenso/lib/server-only/st-confidential-access/rate-limits';
import { getConfidentialAccessCookieNameForApp } from '@documenso/lib/server-only/st-confidential-access/recipient-link-state';
import { getIpAddress } from '@documenso/lib/universal/get-ip-address';
import { sValidator } from '@hono/standard-validator';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import { z } from 'zod';

import type { HonoEnv } from '../../../router';

const route = new Hono<HonoEnv>();

/** A browser sign-in counts; one held for in-person signing does not (as for the file routes). */
const getAccessUserId = async (c: Context<HonoEnv>) => {
  const { session, user } = await getOptionalSessionUnlessHeld(c);

  if (!user || (session && (await getInPersonLockId(session)))) {
    return undefined;
  }

  return user.id;
};

const ZTokenParamsSchema = z.object({ token: z.string().min(1).max(200) });
const ZVerifyBodySchema = z.object({ code: z.string().trim().min(1).max(12) });

const checkLimit = async (
  c: Context<HonoEnv>,
  limiter: typeof confidentialCodeSendRateLimit,
  token: string,
): Promise<Response | null> => {
  let ip = 'unknown';

  try {
    ip = getIpAddress(c.req.raw);
  } catch {
    // An unknown address shares one bucket.
  }

  const result = await limiter.check({ ip, identifier: getTokenRateLimitKey(token) });

  if (!result.isLimited) {
    return null;
  }

  c.header('Retry-After', String(getRetryAfterSeconds(result.reset)));

  return c.json(TOO_MANY_REQUESTS_BODY, 429);
};

const toErrorResponse = (c: Context<HonoEnv>, error: unknown) => {
  if (error instanceof AppError && (error.statusCode === 400 || error.statusCode === 401 || error.statusCode === 403)) {
    return c.json({ error: error.userMessage ?? error.message }, error.statusCode);
  }

  c.get('logger').error({ msg: 'Confidential access code failed', error });

  return c.json({ error: 'Something went wrong. Try again in a moment.' }, 500);
};

/**
 * Solid Ten Sign: the emailed code that opens the signed copy of a confidential document. Not under
 * `/token/*`, because those routes refuse a link that still needs the code.
 */
route.post('/confidential-access/:token/send', sValidator('param', ZTokenParamsSchema), async (c) => {
  const { token } = c.req.valid('param');

  const limited =
    (await checkLimit(c, confidentialCodeSendRateLimit, token)) ??
    (await checkLimit(c, confidentialCodeDailySendRateLimit, token));

  if (limited) {
    return limited;
  }

  try {
    const result = await sendConfidentialAccessCode({
      token,
      userId: await getAccessUserId(c),
      cookieHeader: c.req.header('cookie'),
      requestMetadata: c.get('context').requestMetadata,
    });

    return c.json(result);
  } catch (error) {
    return toErrorResponse(c, error);
  }
});

route.post(
  '/confidential-access/:token/verify',
  sValidator('param', ZTokenParamsSchema),
  sValidator('json', ZVerifyBodySchema),
  async (c) => {
    const { token } = c.req.valid('param');
    const { code } = c.req.valid('json');

    const limited = await checkLimit(c, confidentialCodeVerifyRateLimit, token);

    if (limited) {
      return limited;
    }

    try {
      const result = await verifyConfidentialAccessCode({
        token,
        code,
        userId: await getAccessUserId(c),
        cookieHeader: c.req.header('cookie'),
        requestMetadata: c.get('context').requestMetadata,
      });

      if (result.status !== 'GRANTED') {
        return c.json(result);
      }

      setCookie(c, getConfidentialAccessCookieNameForApp(token), result.cookieValue, {
        httpOnly: true,
        secure: shouldUseSecureCookies(),
        sameSite: 'Lax',
        path: '/',
        maxAge: CONFIDENTIAL_ACCESS_GRANT_MINUTES * 60,
      });

      return c.json({ status: 'GRANTED' as const });
    } catch (error) {
      return toErrorResponse(c, error);
    }
  },
);

export default route;
