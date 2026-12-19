import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';

import { Body, Button, Container, Head, Hr, Html, Preview, Section, Text } from '../components';
import { TemplateBrandingLogo } from '../template-components/template-branding-logo';
import { TemplateFooter } from '../template-components/template-footer';

/**
 * Solid Ten Sign: tells the owner of an agent that a draft waits for review.
 * The agent cannot send; the person opens the draft, checks it and presses Send.
 */
export type StAgentDraftReadyTemplateProps = {
  documentName?: string;
  agentName?: string;
  note?: string | null;
  documentLink?: string;
  assetBaseUrl?: string;
};

export const StAgentDraftReadyTemplate = ({
  documentName = 'Service agreement.pdf',
  agentName = 'Drafting agent',
  note = null,
  documentLink = 'http://localhost:3000',
  assetBaseUrl = 'http://localhost:3002',
}: StAgentDraftReadyTemplateProps) => {
  const { _ } = useLingui();

  const previewText = msg`A draft is ready for your review: "${documentName}"`;

  return (
    <Html>
      <Head />

      <Body className="mx-auto my-auto bg-background font-sans">
        <Preview>{_(previewText)}</Preview>

        <Section>
          <Container className="mx-auto mt-8 mb-2 max-w-xl rounded-lg border border-border border-solid p-4 backdrop-blur-sm">
            <Section>
              <TemplateBrandingLogo assetBaseUrl={assetBaseUrl} className="mb-4 h-6" />

              <Text className="mx-auto mb-0 max-w-[80%] text-center font-semibold text-foreground text-lg">
                <Trans>A draft is ready for your review</Trans>
              </Text>

              <Text className="my-1 text-center text-base text-muted-foreground">
                <Trans>
                  The agent "{agentName}" prepared the draft "{documentName}". Nothing was sent. Open the draft, check
                  the recipients and fields, and send it when it is right.
                </Trans>
              </Text>

              {note && (
                <Text className="my-3 text-center text-muted-foreground text-sm">
                  <Trans>Note from the agent:</Trans> {note}
                </Text>
              )}

              <Section className="my-4 text-center">
                <Button
                  className="inline-flex items-center justify-center rounded-lg bg-primary px-6 py-3 text-center font-medium text-primary-foreground text-sm no-underline"
                  href={documentLink}
                >
                  <Trans>Review draft</Trans>
                </Button>
              </Section>
            </Section>
          </Container>

          <Hr className="mx-auto mt-12 max-w-xl" />

          <Container className="mx-auto max-w-xl">
            <TemplateFooter />
          </Container>
        </Section>
      </Body>
    </Html>
  );
};

export default StAgentDraftReadyTemplate;
