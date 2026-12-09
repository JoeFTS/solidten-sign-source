import {
  getConfidentialLinkRequestView,
  isConfidentialLinkRequestAnsweredByWorkingLink,
} from '@documenso/lib/server-only/st-confidential-access/confidential-link-request';
import { Button } from '@documenso/ui/primitives/button';
import { Trans, useLingui } from '@lingui/react/macro';
import { CircleCheckIcon, LinkIcon, TimerOffIcon } from 'lucide-react';
import { Form, useNavigation } from 'react-router';

import {
  assertApprovePageNotLimited,
  handleConfidentialLinkApproveAction,
} from '~/utils/st-confidential-link-request.server';

import type { Route } from './+types/confidential-link.approve.$token';

/**
 * Solid Ten Sign: the sender (or a team admin) approves a recipient's request for a new link to a
 * confidential document, from the button in the email, without signing in. GET only reads (mail
 * scanners open links); the POST sends the new link. No session or cookie is set here.
 */
export async function loader({ params, request }: Route.LoaderArgs) {
  await assertApprovePageNotLimited({ request, token: params.token });

  const view = await getConfidentialLinkRequestView(params.token);

  if (!view) {
    if (await isConfidentialLinkRequestAnsweredByWorkingLink(params.token)) {
      return { state: 'LINK_WORKS' as const };
    }

    return { state: 'INVALID' as const };
  }

  return {
    state: 'OPEN' as const,
    documentTitle: view.documentTitle,
    recipientName: view.recipientName,
    maskedRecipientEmail: view.maskedRecipientEmail,
    requestedAt: view.requestedAt.toISOString(),
    isSenderDisabled: view.isSenderDisabled,
  };
}

export async function action({ params, request }: Route.ActionArgs) {
  return await handleConfidentialLinkApproveAction({ request, token: params.token });
}

export default function ConfidentialLinkApprovePage({ loaderData, actionData }: Route.ComponentProps) {
  const { i18n } = useLingui();
  const navigation = useNavigation();

  if (actionData?.status === 'SENT') {
    const { maskedRecipientEmail } = actionData;

    return (
      <ApproveNotice
        icon={<CircleCheckIcon className="h-10 w-10 text-green-500" />}
        title={<Trans>New link sent</Trans>}
        testId="confidential-link-approve-done"
      >
        <Trans>A new link was sent to {maskedRecipientEmail}.</Trans>
      </ApproveNotice>
    );
  }

  if (actionData?.status === 'LINK_WORKS' || (loaderData.state === 'LINK_WORKS' && !actionData)) {
    return (
      <ApproveNotice
        icon={<CircleCheckIcon className="h-10 w-10 text-green-500" />}
        title={<Trans>Nothing to send</Trans>}
        testId="confidential-link-approve-link-works"
      >
        <Trans>The recipient's link already works. Nothing was sent.</Trans>
      </ApproveNotice>
    );
  }

  // The action's answer wins over the loader, which runs again after it: a refusal that closed this
  // approver's button must still show its reason, not "no longer valid".
  if (loaderData.state !== 'OPEN' && (actionData?.status === 'REFUSED' || actionData?.status === 'RATE_LIMITED')) {
    return (
      <ApproveNotice
        icon={<TimerOffIcon className="h-10 w-10 text-muted-foreground" />}
        title={<Trans>The new link was not sent</Trans>}
        testId="confidential-link-approve-closed"
      >
        <p data-testid="confidential-link-approve-refused">
          {actionData.status === 'REFUSED' ? (
            actionData.message
          ) : (
            <Trans>Too many tries. Wait an hour and try again.</Trans>
          )}
        </p>
      </ApproveNotice>
    );
  }

  if (actionData?.status === 'INVALID' || loaderData.state !== 'OPEN') {
    return (
      <ApproveNotice
        icon={<TimerOffIcon className="h-10 w-10 text-muted-foreground" />}
        title={<Trans>This link is no longer valid</Trans>}
        testId="confidential-link-approve-invalid"
      >
        <Trans>It was already used, or it has expired. Nothing was sent.</Trans>
      </ApproveNotice>
    );
  }

  const requestedOn = i18n.date(loaderData.requestedAt, { dateStyle: 'medium', timeStyle: 'short' });
  const { documentTitle, recipientName, maskedRecipientEmail } = loaderData;

  return (
    <ApproveNotice
      icon={<LinkIcon className="h-10 w-10 text-documenso-700" />}
      title={<Trans>Send a new link?</Trans>}
      testId="confidential-link-approve"
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-left text-foreground">
        <dt className="text-muted-foreground">
          <Trans>Document</Trans>
        </dt>
        <dd data-testid="confidential-link-approve-title">{documentTitle}</dd>

        <dt className="text-muted-foreground">
          <Trans>Recipient</Trans>
        </dt>
        <dd>{recipientName ? `${recipientName} (${maskedRecipientEmail})` : maskedRecipientEmail}</dd>

        <dt className="text-muted-foreground">
          <Trans>Asked on</Trans>
        </dt>
        <dd suppressHydrationWarning>{requestedOn}</dd>
      </dl>

      <p className="mt-4">
        <Trans>
          The recipient gets the signed-copy email again, with a link that works for the usual number of days.
        </Trans>
      </p>

      {loaderData.isSenderDisabled && (
        <p className="mt-2 text-orange-600" data-testid="confidential-link-approve-sender-disabled">
          <Trans>
            The sender's account is turned off. Solid Ten Sign sends no emails for the documents of a turned-off
            account, so the new link can only be sent once the account is turned on again.
          </Trans>
        </p>
      )}

      {actionData?.status === 'REFUSED' && (
        <p className="mt-4 text-destructive" data-testid="confidential-link-approve-refused">
          {actionData.message}
        </p>
      )}

      {actionData?.status === 'RATE_LIMITED' && (
        <p className="mt-4 text-destructive" data-testid="confidential-link-approve-refused">
          <Trans>Too many tries. Wait an hour and try again.</Trans>
        </p>
      )}

      <Form method="post" className="mt-6">
        <Button
          type="submit"
          loading={navigation.state === 'submitting'}
          data-testid="confidential-link-approve-button"
        >
          <Trans>Send new link</Trans>
        </Button>
      </Form>
    </ApproveNotice>
  );
}

const ApproveNotice = ({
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
