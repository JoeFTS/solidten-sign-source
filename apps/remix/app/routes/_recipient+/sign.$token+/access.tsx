import { getOptionalSessionUnlessHeld } from '@documenso/auth/server/lib/session/staff-two-factor-session';
import { loadRecipientBrandingByTeamId } from '@documenso/lib/server-only/branding/load-recipient-branding';
import { assertRecipientTokenAccess } from '@documenso/lib/server-only/document/assert-recipient-token-access';
import { getInPersonLockId } from '@documenso/lib/server-only/in-person/in-person-lock';
import { CONFIDENTIAL_CODE_MAX_ATTEMPTS } from '@documenso/lib/server-only/st-confidential-access/confidential-access-rules';
import { getRecipientLinkState } from '@documenso/lib/server-only/st-confidential-access/recipient-link-state';
import { prisma } from '@documenso/prisma';
import { Trans } from '@lingui/react/macro';
import { FileXIcon, LockKeyholeIcon, TimerOffIcon } from 'lucide-react';
import { redirect } from 'react-router';
import { DocumentSigningAuthPageView } from '~/components/general/document-signing/document-signing-auth-page';
import { ConfidentialCodeForm } from '~/components/general/document-signing/st-confidential-code-form';
import { ConfidentialLinkRequestPanel } from '~/components/general/document-signing/st-confidential-link-request';
import { RecipientBranding } from '~/components/general/recipient-branding';
import { useCspNonce } from '~/utils/nonce';
import {
  getExpiredLinkRequestState,
  handleConfidentialLinkRequestAction,
} from '~/utils/st-confidential-link-request.server';

import type { Route } from './+types/access';

/**
 * Solid Ten Sign: where a recipient link lands when it may not show its document: deleted by the
 * owner, an expired confidential link, or a confidential copy that needs the emailed code.
 * Nothing about the document is loaded for the first two (not even its title).
 */
export async function loader({ params, request }: Route.LoaderArgs) {
  const { token } = params;

  const { session, user } = await getOptionalSessionUnlessHeld(request);
  const isLocked = session ? Boolean(await getInPersonLockId(session)) : false;

  const linkState = await getRecipientLinkState({
    token,
    userId: user && !isLocked ? user.id : undefined,
    cookieHeader: request.headers.get('cookie'),
  });

  if (linkState.state === 'UNKNOWN') {
    throw new Response('Not Found', { status: 404 });
  }

  if (linkState.state === 'OPEN') {
    throw redirect(`/sign/${encodeURIComponent(token)}`);
  }

  if (linkState.state === 'DELETED') {
    return { state: linkState.state };
  }

  if (linkState.state === 'EXPIRED') {
    return { state: linkState.state, ...(await getExpiredLinkRequestState(linkState.recipientId)) };
  }

  const branding = await loadRecipientBrandingByTeamId({ teamId: linkState.teamId });

  // An account-only recipient signs in first, as on the signing page; no code is sent before that.
  const isAccountAccessValid = await assertRecipientTokenAccess({
    token,
    userId: user && !isLocked ? user.id : undefined,
  })
    .then(() => true)
    .catch(() => false);

  if (!isAccountAccessValid) {
    return { state: 'ACCOUNT_REQUIRED' as const, recipientEmail: linkState.recipient.email, branding };
  }

  const activeCode = await prisma.confidentialAccessCode.findFirst({
    where: {
      recipientId: linkState.recipient.id,
      expiresAt: { gt: new Date() },
      failedAttempts: { lt: CONFIDENTIAL_CODE_MAX_ATTEMPTS },
    },
    select: { recipientId: true },
  });

  return {
    state: linkState.state,
    token,
    maskedEmail: linkState.maskedEmail,
    canEmailCode: linkState.canEmailCode,
    hasActiveCode: Boolean(activeCode),
    branding,
  };
}

export async function action({ params, request }: Route.ActionArgs) {
  return await handleConfidentialLinkRequestAction({ request, token: params.token });
}

export default function RecipientLinkAccessPage({ loaderData, actionData }: Route.ComponentProps) {
  const cspNonce = useCspNonce();

  if (loaderData.state === 'DELETED') {
    return (
      <RecipientLinkNotice
        icon={<FileXIcon className="h-10 w-10 text-muted-foreground" />}
        title={<Trans>This document is no longer available</Trans>}
        testId="recipient-link-deleted"
      >
        <Trans>Contact the sender if you need a copy.</Trans>
      </RecipientLinkNotice>
    );
  }

  if (loaderData.state === 'EXPIRED') {
    return (
      <RecipientLinkNotice
        icon={<TimerOffIcon className="h-10 w-10 text-orange-500" />}
        title={<Trans>This link has expired</Trans>}
        testId="recipient-link-expired"
      >
        <ConfidentialLinkRequestPanel
          canRequest={loaderData.canRequest}
          hasOpenRequest={loaderData.hasOpenRequest}
          actionData={actionData}
        />
      </RecipientLinkNotice>
    );
  }

  if (loaderData.state === 'ACCOUNT_REQUIRED') {
    return (
      <>
        <RecipientBranding branding={loaderData.branding} cspNonce={cspNonce} />
        <DocumentSigningAuthPageView email={loaderData.recipientEmail} />
      </>
    );
  }

  return (
    <>
      <RecipientBranding branding={loaderData.branding} cspNonce={cspNonce} />

      <RecipientLinkNotice
        icon={<LockKeyholeIcon className="h-10 w-10 text-documenso-700" />}
        title={<Trans>This document is confidential</Trans>}
        testId="recipient-link-code"
      >
        {loaderData.canEmailCode ? (
          <ConfidentialCodeForm
            token={loaderData.token}
            maskedEmail={loaderData.maskedEmail}
            hasActiveCode={loaderData.hasActiveCode}
          />
        ) : (
          <Trans>
            This document is confidential, and we have no email address to send you a code. Ask the sender to send you a
            copy.
          </Trans>
        )}
      </RecipientLinkNotice>
    </>
  );
}

const RecipientLinkNotice = ({
  icon,
  title,
  testId,
  children,
}: {
  icon: React.ReactNode;
  title: React.ReactNode;
  testId: string;
  children: React.ReactNode;
}) => (
  <div className="flex flex-col items-center pt-24 lg:pt-36 xl:pt-44" data-testid={testId}>
    <div className="flex items-center gap-x-4">
      {icon}

      <h1 className="max-w-[35ch] text-center font-semibold text-2xl leading-normal md:text-3xl">{title}</h1>
    </div>

    <div className="mt-6 flex max-w-[60ch] flex-col items-center text-center text-muted-foreground text-sm">
      {children}
    </div>
  </div>
);
