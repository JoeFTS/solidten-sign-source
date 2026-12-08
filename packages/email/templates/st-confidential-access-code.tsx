import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Plural, Trans } from '@lingui/react/macro';

import { Body, Container, Head, Heading, Html, Img, Preview, Section, Text } from '../components';
import { TemplateBrandingLogo } from '../template-components/template-branding-logo';
import { TemplateFooter } from '../template-components/template-footer';
import { getEmailAssetUrl } from '../utils/asset-url';

export type ConfidentialAccessCodeEmailTemplateProps = {
  documentTitle: string;
  code: string;
  userName: string;
  expiresInMinutes: number;
  assetBaseUrl?: string;
};

/** Solid Ten Sign: the code a recipient enters to open the signed copy of a confidential document. */
export const ConfidentialAccessCodeEmailTemplate = ({
  documentTitle = 'Contract.pdf',
  code = '123456',
  userName = 'Jane',
  expiresInMinutes = 10,
  assetBaseUrl = 'http://localhost:3002',
}: Partial<ConfidentialAccessCodeEmailTemplateProps>) => {
  const { _ } = useLingui();

  return (
    <Html>
      <Head />

      <Body className="mx-auto my-auto bg-background font-sans">
        <Preview>{_(msg`Your code for ${documentTitle}`)}</Preview>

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
                  <Trans>Your code for "{documentTitle}"</Trans>
                </Heading>

                <Text className="mt-2 text-center text-foreground">
                  {userName ? (
                    <Trans>Hi {userName}, enter this code to open the signed document.</Trans>
                  ) : (
                    <Trans>Enter this code to open the signed document.</Trans>
                  )}
                </Text>

                <Section className="mt-6 rounded-lg bg-muted p-6 text-center">
                  <Text className="font-bold text-2xl text-foreground tracking-wider">{code}</Text>
                </Section>

                <Text className="mt-4 text-center text-muted-foreground text-sm">
                  <Plural
                    value={expiresInMinutes}
                    one="The code works once, for # minute."
                    other="The code works once, for # minutes."
                  />
                </Text>

                <Text className="mt-4 text-center text-muted-foreground text-sm">
                  <Trans>If you did not ask for this, you can ignore this email.</Trans>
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

export default ConfidentialAccessCodeEmailTemplate;
