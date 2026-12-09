import { Button } from '@documenso/ui/primitives/button';
import { Trans } from '@lingui/react/macro';
import { Form, useNavigation } from 'react-router';

import type { ConfidentialLinkRequestActionData } from '~/utils/st-confidential-link-request.server';

export type ConfidentialLinkRequestPanelProps = {
  canRequest: boolean;
  hasOpenRequest: boolean;
  actionData?: ConfidentialLinkRequestActionData;
};

/**
 * Solid Ten Sign: the expired confidential link. A plain form POST, so it works without JavaScript.
 */
export const ConfidentialLinkRequestPanel = ({
  canRequest,
  hasOpenRequest,
  actionData,
}: ConfidentialLinkRequestPanelProps) => {
  const navigation = useNavigation();

  if (actionData?.status === 'REQUESTED') {
    return (
      <p data-testid="confidential-link-requested">
        <Trans>We asked the sender. If they approve, you will get a new link by email.</Trans>
      </p>
    );
  }

  if (actionData?.status === 'RATE_LIMITED') {
    return (
      <p data-testid="confidential-link-request-limited">
        <Trans>You asked for a new link too often. Try again tomorrow, or contact the sender.</Trans>
      </p>
    );
  }

  // Before "already asked": a request left open from an older build, which can never be answered,
  // must not promise an email.
  if (!canRequest || actionData?.status === 'REFUSED') {
    return <Trans>Ask the sender to send you a new copy.</Trans>;
  }

  if (actionData?.status === 'ALREADY_REQUESTED' || hasOpenRequest) {
    return (
      <p data-testid="confidential-link-already-requested">
        <Trans>You already asked for a new link. If the sender approves, you will get it by email.</Trans>
      </p>
    );
  }

  return (
    <>
      <p>
        <Trans>You can ask the sender for a new link. We email them, and you get the new link if they approve.</Trans>
      </p>

      <Form method="post" className="mt-4">
        <Button
          type="submit"
          loading={navigation.state === 'submitting'}
          data-testid="confidential-link-request-button"
        >
          <Trans>Request a new link</Trans>
        </Button>
      </Form>
    </>
  );
};
