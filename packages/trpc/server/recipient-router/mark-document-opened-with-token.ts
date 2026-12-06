import { markDocumentOpenedWithToken } from '@documenso/lib/server-only/document/mark-document-opened';
import { isOpenedBySignerEnabled } from '@documenso/lib/server-only/document/opened-by-signer-flag';
import { assertRateLimit } from '@documenso/lib/server-only/rate-limit/rate-limit-middleware';
import { documentOpenedReportRateLimit } from '@documenso/lib/server-only/rate-limit/rate-limits';
import { getTokenRateLimitKey } from '@documenso/lib/server-only/rate-limit/token-rate-limit-key';

import { maybeAuthenticatedProcedure } from '../trpc';
import {
  ZMarkDocumentOpenedWithTokenRequestSchema,
  ZMarkDocumentOpenedWithTokenResponseSchema,
} from './mark-document-opened-with-token.types';

/**
 * NOTE: PUBLIC. The signing link token authorizes it. Rate limited by token and IP.
 *
 * Solid Ten Sign: the signing page calls this after the first human input
 * (NEXT_PRIVATE_ST_OPENED_BY_SIGNER). It records "opened" with this request's IP and user agent,
 * once; a refused or repeated call records nothing. The answer says only whether the recipient
 * is now recorded as opened, never why not.
 */
export const markDocumentOpenedWithTokenRoute = maybeAuthenticatedProcedure
  .input(ZMarkDocumentOpenedWithTokenRequestSchema)
  .output(ZMarkDocumentOpenedWithTokenResponseSchema)
  .mutation(async ({ input, ctx }) => {
    const { token } = input;

    if (!isOpenedBySignerEnabled()) {
      return { isOpened: false };
    }

    assertRateLimit(
      await documentOpenedReportRateLimit.check({
        ip: ctx.metadata.requestMetadata.ipAddress ?? 'unknown',
        identifier: getTokenRateLimitKey(token),
      }),
    );

    const result = await markDocumentOpenedWithToken({
      token,
      userId: ctx.user?.id,
      requestMetadata: ctx.metadata.requestMetadata,
    });

    return { isOpened: result.status !== 'NOT_ALLOWED' };
  });
