import { Alert, AlertDescription, AlertTitle } from '@documenso/ui/primitives/alert';
import { Trans } from '@lingui/react/macro';
import { ShieldAlertIcon } from 'lucide-react';

export const StaffTwoFactorSetupNotice = () => {
  return (
    <Alert variant="warning" className="mb-6" data-testid="staff-2fa-setup-notice">
      <ShieldAlertIcon className="h-5 w-5" />

      <AlertTitle>
        <Trans>Set up an authenticator app to continue</Trans>
      </AlertTitle>

      <AlertDescription>
        <Trans>
          Solid Ten Sign needs an authenticator app on every staff account. Set it up below to continue. Save your
          backup codes somewhere safe.
        </Trans>{' '}
        <Trans>If it asks you to sign in again, sign out and sign in with a new link, then set it up right away.</Trans>
      </AlertDescription>
    </Alert>
  );
};

export const StaffTwoFactorRequiredNote = () => {
  return (
    <p className="text-muted-foreground text-sm" data-testid="staff-2fa-required-note">
      <Trans>Solid Ten Sign needs an authenticator app on every staff account, so it cannot be turned off.</Trans>
    </p>
  );
};
