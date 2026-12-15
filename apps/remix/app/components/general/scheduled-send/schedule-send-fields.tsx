import { DEFAULT_DOCUMENT_TIME_ZONE } from '@documenso/lib/constants/time-zones';
import { getDefaultScheduledSendLocalDateTime } from '@documenso/lib/utils/scheduled-send';
import { readBrowserTimeZone } from '@documenso/lib/utils/time-zone';
import { Input } from '@documenso/ui/primitives/input';
import { Label } from '@documenso/ui/primitives/label';
import { Switch } from '@documenso/ui/primitives/switch';
import { Trans } from '@lingui/react/macro';
import { useId } from 'react';

export type ScheduleSendValue = {
  isEnabled: boolean;
  localDateTime: string;
  timezone: string;
};

// Solid Ten Sign: the browser's zone, mapped to its canonical name by the bundled zone table (old
// names such as "Europe/Kiev" become "Europe/Kyiv"). This is the name sent to the server and shown.
export const getBrowserTimezone = () => readBrowserTimeZone() ?? DEFAULT_DOCUMENT_TIME_ZONE;

export const createDefaultScheduleSendValue = (): ScheduleSendValue => {
  const timezone = getBrowserTimezone();

  // Solid Ten Sign: the math uses a name this browser can compute with: its own reported id
  // ("Europe/Kiev" on zone data older than tzdata 2022b) when the canonical name is unknown to it.
  // Both names are the same zone, so the wall clock is the same.
  return {
    isEnabled: false,
    localDateTime: getDefaultScheduledSendLocalDateTime(timezone),
    timezone,
  };
};

export type ScheduleSendFieldsProps = {
  value: ScheduleSendValue;
  onChange: (value: ScheduleSendValue) => void;
  disabled?: boolean;
};

/**
 * "Send later" switch and time picker for the send dialog. The time is the
 * sender's wall clock; the server converts it with the timezone shown here.
 */
export const ScheduleSendFields = ({ value, onChange, disabled }: ScheduleSendFieldsProps) => {
  const switchId = useId();
  const inputId = useId();

  return (
    <div className="mt-4 rounded-lg border p-3" data-testid="schedule-send-fields">
      <div className="flex items-center justify-between">
        <Label htmlFor={switchId}>
          <Trans>Send later</Trans>
        </Label>

        <Switch
          id={switchId}
          checked={value.isEnabled}
          disabled={disabled}
          onCheckedChange={(isEnabled) => onChange({ ...value, isEnabled })}
        />
      </div>

      {value.isEnabled && (
        <div className="mt-3 space-y-1">
          <Label htmlFor={inputId}>
            <Trans>Send on</Trans>
          </Label>

          <Input
            id={inputId}
            type="datetime-local"
            value={value.localDateTime}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, localDateTime: event.target.value.slice(0, 16) })}
          />

          <p className="text-muted-foreground text-xs">
            <Trans>Time zone: {value.timezone}</Trans>
          </p>
        </div>
      )}
    </div>
  );
};
