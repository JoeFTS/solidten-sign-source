import { ST_EMAIL_MESSAGE_MAX_LENGTH, ST_EMAIL_SUBJECT_MAX_LENGTH } from '@documenso/lib/types/st-email-defaults';
import { ST_EMAIL_PLACEHOLDERS } from '@documenso/lib/utils/st-email-template';
import { FormControl, FormDescription, FormField, FormMessage } from '@documenso/ui/primitives/form/form';
import { Input } from '@documenso/ui/primitives/input';
import { Textarea } from '@documenso/ui/primitives/textarea';
import { Trans } from '@lingui/react/macro';
import type { UseFormReturn } from 'react-hook-form';

import type { TEmailPreferencesFormSchema } from './email-preferences-form';
import { InheritableField } from './inheritable-field';

export type StEmailStandardFieldsProps = {
  form: UseFormReturn<TEmailPreferencesFormSchema>;
  canInherit: boolean;
};

/**
 * Solid Ten Sign: the standard subject and message of a signing request. A document's own subject
 * or message wins; with neither, the built-in text is used.
 */
export const StEmailStandardFields = ({ form, canInherit }: StEmailStandardFieldsProps) => {
  return (
    <>
      <FormField
        control={form.control}
        name="stEmailSubject"
        render={({ field }) => (
          <InheritableField
            canInherit={canInherit}
            isInherited={field.value === null}
            label={<Trans>Standard subject</Trans>}
            testId="st-email-subject"
          >
            <FormControl>
              <Input
                {...field}
                value={field.value ?? ''}
                onChange={(event) => field.onChange(event.target.value || null)}
                maxLength={ST_EMAIL_SUBJECT_MAX_LENGTH}
                data-testid="st-email-subject-input"
              />
            </FormControl>
            <FormMessage />
            <FormDescription>
              <Trans>The subject of a signing request when the document has none of its own.</Trans>{' '}
              <StPlaceholderHint />
              {canInherit && (
                <span>
                  {' '}
                  <Trans>Leave blank to inherit from the organisation.</Trans>
                </span>
              )}
            </FormDescription>
          </InheritableField>
        )}
      />

      <FormField
        control={form.control}
        name="stEmailMessage"
        render={({ field }) => (
          <InheritableField
            canInherit={canInherit}
            isInherited={field.value === null}
            label={<Trans>Standard message</Trans>}
            testId="st-email-message"
          >
            <FormControl>
              <Textarea
                {...field}
                value={field.value ?? ''}
                onChange={(event) => field.onChange(event.target.value || null)}
                maxLength={ST_EMAIL_MESSAGE_MAX_LENGTH}
                className="min-h-32"
                data-testid="st-email-message-input"
              />
            </FormControl>
            <FormMessage />
            <FormDescription>
              <Trans>The message of a signing request when the document has none of its own.</Trans>{' '}
              <StPlaceholderHint />
              {canInherit && (
                <span>
                  {' '}
                  <Trans>Leave blank to inherit from the organisation.</Trans>
                </span>
              )}
            </FormDescription>
          </InheritableField>
        )}
      />
    </>
  );
};

const StPlaceholderHint = () => (
  <span>
    <Trans>You can use:</Trans> {ST_EMAIL_PLACEHOLDERS.join(', ')}.
  </span>
);
