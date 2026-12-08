import signingCelebration from '@documenso/assets/images/signing-celebration.png';
import { getOptionalSessionUnlessHeld } from '@documenso/auth/server/lib/session/staff-two-factor-session';
import { useOptionalSession } from '@documenso/lib/client-only/providers/session';
import { isSignupEnabledForProvider } from '@documenso/lib/constants/auth';
import { loadRecipientBrandingByTeamId } from '@documenso/lib/server-only/branding/load-recipient-branding';
import { getDocumentAndSenderByToken } from '@documenso/lib/server-only/document/get-document-by-token';
import { isRecipientAuthorized } from '@documenso/lib/server-only/document/is-recipient-authorized';
import {
  getCompletedCopyDelivery,
  isCompletedCopyEmailed,
} from '@documenso/lib/server-only/email/completed-copy-delivery';
import { getFieldsForToken } from '@documenso/lib/server-only/field/get-fields-for-token';
import { getPublicFormThankYouMessage } from '@documenso/lib/server-only/public-form/public-form-responses';
import { getRecipientByToken } from '@documenso/lib/server-only/recipient/get-recipient-by-token';
import { getRecipientSignatures } from '@documenso/lib/server-only/recipient/get-recipient-signatures';
import { getUserByEmail } from '@documenso/lib/server-only/user/get-user-by-email';
import { isDocumentCompleted } from '@documenso/lib/utils/document';
import { trpc } from '@documenso/trpc/react';
import { DocumentShareButton } from '@documenso/ui/components/document/document-share-button';
import { SigningCard3D } from '@documenso/ui/components/signing-card';
import { cn } from '@documenso/ui/lib/utils';
import { Badge } from '@documenso/ui/primitives/badge';
import { Button } from '@documenso/ui/primitives/button';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { DocumentStatus, FieldType, RecipientRole } from '@prisma/client';
import { CheckCircle2, Clock8, DownloadIcon, Loader2 } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useRevalidator } from 'react-router';
import { match } from 'ts-pattern';

import { EnvelopeDownloadDialog } from '~/components/dialogs/envelope-download-dialog';
import { ClaimAccount } from '~/components/general/claim-account';
import { DocumentSigningAuthPageView } from '~/components/general/document-signing/document-signing-auth-page';
import { RecipientBranding } from '~/components/general/recipient-branding';
import { useCspNonce } from '~/utils/nonce';
import { redirectIfRecipientLinkClosed } from '~/utils/recipient-link-gate.server';
import type { Route } from './+types/complete';

export async function loader({ params, request }: Route.LoaderArgs) {
  const { user } = await getOptionalSessionUnlessHeld(request);

  const { token } = params;

  if (!token) {
    throw new Response('Not Found', { status: 404 });
  }

  // Solid Ten Sign: deleted, expired or confidential (code needed) goes to /sign/<token>/access.
  await redirectIfRecipientLinkClosed({ request: request, token });

  const document = await getDocumentAndSenderByToken({
    token,
    requireAccessAuth: false,
  }).catch(() => null);

  if (!document || !document.documentData) {
    throw new Response('Not Found', { status: 404 });
  }

  const branding = await loadRecipientBrandingByTeamId({ teamId: document.teamId });

  const [fields, recipient] = await Promise.all([
    getFieldsForToken({ token }),
    getRecipientByToken({ token }).catch(() => null),
  ]);

  if (!recipient) {
    throw new Response('Not Found', { status: 404 });
  }

  const isDocumentAccessValid = await isRecipientAuthorized({
    type: 'ACCESS',
    documentAuthOptions: document.authOptions,
    recipient,
    userId: user?.id,
  });

  if (!isDocumentAccessValid) {
    return {
      isDocumentAccessValid: false,
      recipientEmail: recipient.email,
      branding,
    } as const;
  }

  const signatures = await getRecipientSignatures({ recipientId: recipient.id });
  const isExistingUser = await getUserByEmail({ email: recipient.email })
    .then((u) => !!u)
    .catch(() => false);

  const recipientName =
    recipient.name || fields.find((field) => field.type === FieldType.NAME)?.customText || recipient.email;

  const canSignUp = !isExistingUser && isSignupEnabledForProvider('email');

  const canRedirectToFolder = user && document.userId === user.id && document.folderId && document.team?.url;

  const returnToHomePath = canRedirectToFolder ? `/t/${document.team.url}/documents/f/${document.folderId}` : '/';

  const publicFormThankYouMessage = await getPublicFormThankYouMessage({
    envelopeId: document.envelopeId,
    recipientEmail: recipient.email,
  });

  // Solid Ten Sign (RT3-L3): say "download" when the copy comes as a link, not an attachment.
  const completedCopyDelivery = await getCompletedCopyDelivery({
    envelopeId: document.envelopeId,
    recipientEmail: recipient.email,
  }).catch(() => 'ATTACHMENT' as const);

  // Solid Ten Sign (A-1): no "you will receive an email copy" for someone who will not get one
  // (an address a visitor typed on a shared link or public form is never mailed).
  const isCopyEmailed = await isCompletedCopyEmailed({
    envelopeId: document.envelopeId,
    recipientId: recipient.id,
  }).catch(() => true);

  return {
    isDocumentAccessValid: true,
    publicFormThankYouMessage,
    completedCopyDelivery,
    isCopyEmailed,
    canSignUp,
    recipientName,
    recipientEmail: recipient.email,
    signatures,
    document,
    recipient,
    returnToHomePath,
    branding,
  };
}

export default function CompletedSigningPage({ loaderData }: Route.ComponentProps) {
  const { _ } = useLingui();

  const { sessionData } = useOptionalSession();
  const user = sessionData?.user;
  const cspNonce = useCspNonce();

  const {
    isDocumentAccessValid,
    canSignUp,
    recipientName,
    signatures,
    document,
    recipient,
    recipientEmail,
    returnToHomePath,
    branding,
    publicFormThankYouMessage,
    completedCopyDelivery,
    isCopyEmailed,
  } = loaderData;

  // Poll signing status every few seconds
  const { data: signingStatusData } = trpc.envelope.signingStatus.useQuery(
    {
      token: recipient?.token || '',
    },
    {
      refetchInterval: 3000,
      initialData: match(document?.status)
        .with(DocumentStatus.COMPLETED, () => ({ status: 'COMPLETED' }) as const)
        .with(DocumentStatus.REJECTED, () => ({ status: 'REJECTED' }) as const)
        .with(DocumentStatus.PENDING, () => ({ status: 'PENDING' }) as const)
        .otherwise(() => ({ status: 'PENDING' }) as const),
    },
  );

  // Use signing status from query if available, otherwise fall back to document status
  const signingStatus = signingStatusData?.status ?? 'PENDING';

  // Solid Ten Sign (A-1): once sealed, load the page again so "Download" appears without a manual
  // reload (a visitor whose copy is not emailed has only this page).
  const { revalidate } = useRevalidator();
  const isLoadedAsCompleted = document ? isDocumentCompleted(document) : false;

  useEffect(() => {
    if (signingStatus === 'COMPLETED' && !isLoadedAsCompleted) {
      void revalidate();
    }
  }, [signingStatus, isLoadedAsCompleted]);

  if (!isDocumentAccessValid) {
    return (
      <>
        <RecipientBranding branding={branding} cspNonce={cspNonce} />
        <DocumentSigningAuthPageView email={recipientEmail} />
      </>
    );
  }

  return (
    <>
      <RecipientBranding branding={branding} cspNonce={cspNonce} />
      <div
        className={cn(
          '-mx-4 flex flex-col items-center overflow-hidden px-4 pt-16 md:-mx-8 md:px-8 lg:pt-20 xl:pt-28',
          { 'pt-0 lg:pt-0 xl:pt-0': canSignUp },
        )}
      >
        <div
          className={cn('relative mt-6 flex w-full flex-col items-center justify-center', {
            'mt-0 flex-col divide-y overflow-hidden pt-6 md:pt-16 lg:flex-row lg:divide-x lg:divide-y-0 lg:pt-20 xl:pt-24':
              canSignUp,
          })}
        >
          <div
            className={cn('flex flex-col items-center', {
              'mb-8 p-4 md:mb-0 md:p-12': canSignUp,
            })}
          >
            <Badge variant="neutral" size="default" className="mb-6 rounded-xl border bg-transparent">
              <span className="block max-w-[10rem] truncate font-medium hover:underline md:max-w-[20rem]">
                {document.title}
              </span>
            </Badge>

            {/* Card with recipient */}
            <SigningCard3D
              name={recipientName}
              signature={signatures.at(0)}
              signingCelebrationImage={signingCelebration}
            />

            <h2 className="mt-6 max-w-[35ch] text-center font-semibold text-2xl leading-normal md:text-3xl lg:text-4xl">
              {recipient.role === RecipientRole.SIGNER && <Trans>Document Signed</Trans>}
              {recipient.role === RecipientRole.VIEWER && <Trans>Document Viewed</Trans>}
              {recipient.role === RecipientRole.APPROVER && <Trans>Document Approved</Trans>}
            </h2>

            {publicFormThankYouMessage && (
              <p
                className="mt-4 max-w-[60ch] whitespace-pre-wrap text-center text-muted-foreground"
                data-testid="public-form-thank-you"
              >
                {publicFormThankYouMessage}
              </p>
            )}

            {match({ status: signingStatus, deletedAt: document.deletedAt })
              .with({ status: 'COMPLETED' }, () => (
                <div className="mt-4 flex items-center text-center text-documenso-700">
                  <CheckCircle2 className="mr-2 h-5 w-5" />
                  <span className="text-sm">
                    <Trans>Everyone has signed</Trans>
                  </span>
                </div>
              ))
              .with({ status: 'PROCESSING' }, () => (
                <div className="mt-4 flex items-center text-center text-orange-600">
                  <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                  <span className="text-sm">
                    <Trans>Processing document</Trans>
                  </span>
                </div>
              ))
              .with({ deletedAt: null }, () => (
                <div className="mt-4 flex items-center text-center text-blue-600">
                  <Clock8 className="mr-2 h-5 w-5" />
                  <span className="text-sm">
                    <Trans>Waiting for others to sign</Trans>
                  </span>
                </div>
              ))
              .otherwise(() => (
                <div className="flex items-center text-center text-red-600">
                  <Clock8 className="mr-2 h-5 w-5" />
                  <span className="text-sm">
                    <Trans>Document no longer available to sign</Trans>
                  </span>
                </div>
              ))}

            {match({ status: signingStatus, deletedAt: document.deletedAt })
              .with({ status: 'COMPLETED' }, () => (
                <p className="mt-2.5 max-w-[60ch] text-center font-medium text-muted-foreground/60 text-sm md:text-base">
                  {!isCopyEmailed ? (
                    <Trans>Everyone has signed! Your copy is not sent by email. Download it here.</Trans>
                  ) : completedCopyDelivery === 'LINK' ? (
                    <Trans>Everyone has signed! Download your signed copy here.</Trans>
                  ) : (
                    <Trans>Everyone has signed! You will receive an email copy of the signed document.</Trans>
                  )}
                </p>
              ))
              .with({ status: 'PROCESSING' }, () => (
                <p className="mt-2.5 max-w-[60ch] text-center font-medium text-muted-foreground/60 text-sm md:text-base">
                  {!isCopyEmailed ? (
                    <Trans>
                      All recipients have signed. The document is being processed. Your copy is not sent by email: you
                      can download it on this page in a moment.
                    </Trans>
                  ) : completedCopyDelivery === 'LINK' ? (
                    <Trans>
                      All recipients have signed. The document is being processed; you will get an email with a link to
                      download your signed copy shortly.
                    </Trans>
                  ) : (
                    <Trans>
                      All recipients have signed. The document is being processed and you will receive an email copy
                      shortly.
                    </Trans>
                  )}
                </p>
              ))
              .with({ deletedAt: null }, () => (
                <p className="mt-2.5 max-w-[60ch] text-center font-medium text-muted-foreground/60 text-sm md:text-base">
                  {!isCopyEmailed ? (
                    <Trans>
                      Your copy is not sent by email. Once everyone has signed, you can download it on this page. Keep
                      this page's address to come back.
                    </Trans>
                  ) : completedCopyDelivery === 'LINK' ? (
                    <Trans>
                      Once everyone has signed, you will get an email with a link to download your signed copy.
                    </Trans>
                  ) : (
                    <Trans>You will receive an email copy of the signed document once everyone has signed.</Trans>
                  )}
                </p>
              ))
              .otherwise(() => (
                <p className="mt-2.5 max-w-[60ch] text-center font-medium text-muted-foreground/60 text-sm md:text-base">
                  <Trans>
                    This document has been cancelled by the owner and is no longer available for others to sign.
                  </Trans>
                </p>
              ))}

            <div className="mt-8 flex w-full max-w-xs flex-col items-stretch gap-4 md:w-auto md:max-w-none md:flex-row md:items-center">
              <DocumentShareButton
                documentId={document.id}
                token={recipient.token}
                className="w-full max-w-none md:flex-1"
              />

              {isDocumentCompleted(document) && (
                <EnvelopeDownloadDialog
                  envelopeId={document.envelopeId}
                  envelopeStatus={document.status}
                  envelopeItems={document.envelopeItems}
                  token={recipient?.token}
                  trigger={
                    <Button type="button" variant="outline" className="flex-1 md:flex-initial">
                      <DownloadIcon className="mr-2 h-5 w-5" />
                      <Trans>Download</Trans>
                    </Button>
                  }
                />
              )}

              {user && (
                <Button asChild>
                  <Link to={returnToHomePath}>
                    <Trans>Go Back Home</Trans>
                  </Link>
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-col items-center">
            {canSignUp && (
              <div className="flex max-w-xl flex-col items-center justify-center p-4 md:p-12">
                <h2 className="mt-8 text-center font-semibold text-xl md:mt-0">
                  <Trans>Need to sign documents?</Trans>
                </h2>

                <p className="mt-4 max-w-[55ch] text-center text-muted-foreground/60 leading-normal">
                  <Trans>Create your account and start using state-of-the-art document signing.</Trans>
                </p>

                <ClaimAccount defaultName={recipientName} defaultEmail={recipient.email} />
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
