/**
 * Solid Ten Sign (A2-16): creating an API token is a credential change.
 *
 * A token acts as the user on the API until it expires, and it is not ended by
 * sign out everywhere, a password change or turning on 2FA. So a stale or stolen
 * browser session must not be able to make one. Creating a token needs the same
 * step-up as the other credential changes: a sign-in from the last 10 minutes in
 * the user's own browser (not an API token, an embed or an in-person device), and
 * the current 2FA code when 2FA is on. Every new token is written to the log.
 *
 * Chosen on purpose: existing tokens are NOT ended by sign out everywhere or a
 * credential change. Tokens drive integrations of the whole team, and ending them
 * on a password change would break those without warning. The token dialog says
 * so, and tokens stay listed (and deletable) on the team's API tokens page.
 */
import {
  API_TOKEN_SIGN_IN_AGAIN_MESSAGE,
  API_TOKEN_TWO_FACTOR_REQUIRED_MESSAGE,
  SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN_CODE,
  TWO_FACTOR_CODE_REQUIRED_TO_CHANGE_SIGN_IN_CODE,
} from '../../constants/credential-step-up';
import type { RequestMetadata } from '../../universal/extract-request-metadata';
import { logger } from '../../utils/logger';
import { assertSessionFreshForCredentialChange, assertTwoFactorForCredentialChange } from '../auth/credential-step-up';

type StepUpSession = { createdAt: Date; isEmbed?: boolean; stInPersonSessionId?: string | null };

export const assertApiTokenCreateStepUp = async ({
  session,
  userId,
  twoFactorCode,
}: {
  session: StepUpSession | null;
  userId: number;
  twoFactorCode?: string | null;
}) => {
  // The credential-change step-up, with words that name the API token (A2-16 review).
  assertSessionFreshForCredentialChange(session, new Date(), {
    code: SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN_CODE,
    message: API_TOKEN_SIGN_IN_AGAIN_MESSAGE,
  });

  await assertTwoFactorForCredentialChange({
    userId,
    twoFactorCode,
    error: { code: TWO_FACTOR_CODE_REQUIRED_TO_CHANGE_SIGN_IN_CODE, message: API_TOKEN_TWO_FACTOR_REQUIRED_MESSAGE },
  });
};

export const logApiTokenCreated = ({
  userId,
  teamId,
  tokenId,
  hasExpiry,
  requestMetadata,
}: {
  userId: number;
  teamId: number;
  tokenId: number;
  hasExpiry: boolean;
  requestMetadata?: RequestMetadata;
}) => {
  logger.info({
    msg: 'API token created',
    event: 'API_TOKEN_CREATED',
    userId,
    teamId,
    tokenId,
    hasExpiry,
    ipAddress: requestMetadata?.ipAddress,
    userAgent: requestMetadata?.userAgent,
  });
};
