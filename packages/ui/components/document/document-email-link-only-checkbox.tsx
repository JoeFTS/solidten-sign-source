import type { TDocumentEmailSettings } from '@documenso/lib/types/document-email';
import { Trans } from '@lingui/react/macro';

import { Checkbox } from '../../primitives/checkbox';

const CHECKBOX_ID = 'completedCopyLinkOnly';

type DocumentEmailLinkOnlyCheckboxProps = {
  value: TDocumentEmailSettings;
  onChange: (value: TDocumentEmailSettings) => void;
};

/**
 * Solid Ten Sign: the "confidential" choice. Shown with every recipient email setting, because it
 * also governs the owner's copy and the copy of a signer hosted in person.
 */
export const DocumentEmailLinkOnlyCheckbox = ({ value, onChange }: DocumentEmailLinkOnlyCheckboxProps) => {
  return (
    <div className="flex flex-row items-start" data-testid="email-link-only">
      <Checkbox
        id={CHECKBOX_ID}
        className="mt-0.5 h-5 w-5"
        checked={value.completedCopyLinkOnly ?? false}
        onCheckedChange={(checked) => onChange({ ...value, completedCopyLinkOnly: Boolean(checked) })}
      />

      <label className="ml-2 flex flex-col text-muted-foreground text-sm" htmlFor={CHECKBOX_ID}>
        <span>
          <Trans>Confidential: email a download link only, no attached PDF</Trans>
        </span>
        <span className="text-muted-foreground/80 text-xs">
          <Trans>Signers get a link to download the signed document instead of a copy in their inbox.</Trans>
        </span>
      </label>
    </div>
  );
};
