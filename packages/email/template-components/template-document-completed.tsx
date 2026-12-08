import { Trans } from '@lingui/react/macro';

import { Button, Column, Img, Section, Text } from '../components';
import { getEmailAssetUrl } from '../utils/asset-url';
import { TemplateDocumentImage } from './template-document-image';

export interface TemplateDocumentCompletedProps {
  downloadLink: string;
  documentName: string;
  assetBaseUrl: string;
  customBody?: string;
  /** Solid Ten: false when the signed document is not attached (too large, or confidential); the button is the way to get it. */
  isDocumentAttached?: boolean;
  /** Solid Ten: the sender marked the document confidential, so it is never attached, whatever its size. */
  isLinkOnly?: boolean;
}

export const TemplateDocumentCompleted = ({
  downloadLink,
  documentName,
  assetBaseUrl,
  customBody,
  isDocumentAttached = true,
  isLinkOnly = false,
}: TemplateDocumentCompletedProps) => {
  return (
    <>
      <TemplateDocumentImage className="mt-6" assetBaseUrl={assetBaseUrl} />

      <Section>
        <Section className="mb-4">
          <Column align="center">
            <Text className="font-semibold text-base text-foreground">
              <Img
                src={getEmailAssetUrl(assetBaseUrl, 'static/completed.png')}
                className="-mt-0.5 mr-2 inline h-7 w-7 align-middle"
                alt=""
              />
              <Trans>Completed</Trans>
            </Text>
          </Column>
        </Section>

        <Text className="mb-0 text-center font-semibold text-foreground text-lg">
          {customBody || <Trans>“{documentName}” was signed by all signers</Trans>}
        </Text>

        <Text className="my-1 text-center text-base text-muted-foreground">
          {isDocumentAttached ? (
            <Trans>Continue by downloading the document.</Trans>
          ) : isLinkOnly ? (
            <Trans>
              This document is confidential, so it is not attached to this email. Use the button below to download it.
            </Trans>
          ) : (
            <Trans>
              The signed document is too large to attach to this email. Use the button below to download it.
            </Trans>
          )}
        </Text>

        <Section className="mt-8 mb-6 text-center">
          <Button
            className="rounded-lg border border-border border-solid px-4 py-2 text-center font-medium text-foreground text-sm no-underline"
            href={downloadLink}
          >
            <Img
              src={getEmailAssetUrl(assetBaseUrl, 'static/download.png')}
              className="mr-2 mb-0.5 inline h-5 w-5 align-middle"
              alt=""
            />
            {isDocumentAttached ? <Trans>Download</Trans> : <Trans>Download your signed document</Trans>}
          </Button>
        </Section>
      </Section>
    </>
  );
};

export default TemplateDocumentCompleted;
