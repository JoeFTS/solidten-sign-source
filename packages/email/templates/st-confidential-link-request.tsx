import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Plural, Trans } from '@lingui/react/macro';

import { Body, Button, Container, Head, Heading, Html, Img, Preview, Section, Text } from '../components';
import { TemplateBrandingLogo } from '../template-components/template-branding-logo';
import { TemplateFooter } from '../template-components/template-footer';
import { getEmailAssetUrl } from '../utils/asset-url';

export type ConfidentialLinkRequestEmailTemplateProps = {
  documentTitle: string;
  recipientName: string;
  recipientEmail: string;
  /** Already formatted in the email's language; empty when unknown. */
  linkExpiredOn: string;
  reviewUrl: string;
  validDays: number;
  assetBaseUrl?: string;
};

/**
 * Solid Ten Sign: to the sender (or a team admin) when a recipient's confidential link expired and
 * they asked for a new one. No document content, no attachment: only who asked and the button.
 */
export const ConfidentialLinkRequestEmailTemplate = ({
  documentTitle = 'Contract.pdf',
  recipientName = 'Jane Doe',
  recipientEmail = 'jane@example.com',
  linkExpiredOn = 'Feb 7, 2027',
  reviewUrl = 'http://localhost:3002/confidential-link/approve/token',
  validDays = 7,
  assetBaseUrl = 'http://localhost:3002',
}: Partial<ConfidentialLinkRequestEmailTemplateProps>) => {
  const { _ } = useLingui();

  const who = recipientName ? `${recipientName} (${recipientEmail})` : recipientEmail;

  return (
    <Html>
      <Head />

      <Body className="mx-auto my-auto bg-background font-sans">
        <Preview>{_(msg`${who} asked for a new link to "${documentTitle}"`)}</Preview>

        <Section>
          <Container className="mx-auto mt-8 mb-2 max-w-xl rounded-lg border border-border border-solid p-4 backdrop-blur-sm">
            <Section>
              <TemplateBrandingLogo assetBaseUrl={assetBaseUrl} className="mb-4 h-6" />

              <Img
                src={getEmailAssetUrl(assetBaseUrl, 'static/document.png')}
                alt="Document"
                className="mx-auto h-12 w-12"
              />

              <Section className="mt-8">
                <Heading className="text-center font-semibold text-foreground text-lg">
                  <Trans>A recipient asked for a new link</Trans>
                </Heading>

                <Text className="mt-2 text-center text-foreground">
                  <Trans>
                    {who} asked for a new link to the signed document "{documentTitle}".
                  </Trans>{' '}
                  {linkExpiredOn && <Trans>Their link expired on {linkExpiredOn}.</Trans>}
                </Text>

                <Section className="mt-6 mb-2 text-center">
                  <Button
                    className="inline-flex items-center justify-center rounded-lg bg-primary px-6 py-3 text-center font-medium text-base text-primary-foreground no-underline"
                    href={reviewUrl}
                  >
                    <Trans>Review request</Trans>
                  </Button>
                </Section>

                <Text className="mt-4 text-center text-muted-foreground text-sm">
                  <Plural
                    value={validDays}
                    one="The button works once and ends in # day. You do not need to sign in."
                    other="The button works once and ends in # days. You do not need to sign in."
                  />
                </Text>

                <Text className="mt-4 text-center text-muted-foreground text-sm">
                  <Trans>If you do not want to send a new link, ignore this email.</Trans>
                </Text>
              </Section>
            </Section>
          </Container>

          <div className="mx-auto mt-12 max-w-xl" />

          <Container className="mx-auto max-w-xl">
            <TemplateFooter isDocument={false} />
          </Container>
        </Section>
      </Body>
    </Html>
  );
};

export default ConfidentialLinkRequestEmailTemplate;
