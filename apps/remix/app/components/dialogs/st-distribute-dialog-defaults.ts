import { DO_NOT_INVALIDATE_QUERY_ON_MUTATION } from '@documenso/lib/constants/trpc';
import { resolveStDialogFieldValue } from '@documenso/lib/utils/st-distribute-meta';
import { trpc } from '@documenso/trpc/react';
import type { TGetStEmailDefaultsResponse } from '@documenso/trpc/server/envelope-router/get-st-email-defaults.types';
import { useEffect, useRef } from 'react';
import type { UseFormReturn } from 'react-hook-form';

import type { TEnvelopeDistributeFormSchema } from './envelope-distribute-dialog';

type StoredMeta = {
  emailReplyTo: string | null;
  subject: string | null;
  message: string | null;
} | null;

type UseStDistributeDialogDefaultsOptions = {
  envelope: { id: string; documentMeta: StoredMeta };
  form: UseFormReturn<TEnvelopeDistributeFormSchema>;
  isOpen: boolean;
};

/**
 * Solid Ten Sign: fills the Send dialog with the values an email would use when nothing is typed on
 * the document: the sender's address as Reply To, the team's standard subject and message (raw, with
 * their placeholders). A field the user already edited is left alone.
 */
export const useStDistributeDialogDefaults = ({ envelope, form, isOpen }: UseStDistributeDialogDefaultsOptions) => {
  const query = trpc.envelope.editor.getStEmailDefaults.useQuery(
    { envelopeId: envelope.id },
    { enabled: isOpen, refetchOnWindowFocus: false, ...DO_NOT_INVALIDATE_QUERY_ON_MUTATION },
  );

  const { data } = query;

  // Once per opening: a later refetch must not refill a field the user has emptied.
  const hasPrefilledRef = useRef(false);

  // The form is built once per page: start each opening from what is stored now (it may have
  // changed in the settings dialog), so an earlier prefill is never sent as "typed".
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    form.reset({
      meta: {
        ...form.getValues('meta'),
        emailReplyTo: envelope.documentMeta?.emailReplyTo || undefined,
        subject: envelope.documentMeta?.subject ?? '',
        message: envelope.documentMeta?.message ?? '',
      },
    });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      hasPrefilledRef.current = false;

      return;
    }

    if (!data || hasPrefilledRef.current) {
      return;
    }

    hasPrefilledRef.current = true;

    if (!envelope.documentMeta?.emailReplyTo && data.senderReplyTo) {
      prefillUntouchedField(form, 'meta.emailReplyTo', data.senderReplyTo);
    }

    if (!envelope.documentMeta?.subject && data.standardSubject) {
      prefillUntouchedField(form, 'meta.subject', data.standardSubject);
    }

    if (!envelope.documentMeta?.message && data.standardMessage) {
      prefillUntouchedField(form, 'meta.message', data.standardMessage);
    }
  }, [data, isOpen]);

  return query;
};

const prefillUntouchedField = (
  form: UseFormReturn<TEnvelopeDistributeFormSchema>,
  name: 'meta.emailReplyTo' | 'meta.subject' | 'meta.message',
  value: string,
) => {
  if (form.getFieldState(name).isDirty) {
    return;
  }

  form.setValue(name, value, { shouldDirty: false });
};

type ToStDistributeMetaOptions = {
  formMeta: TEnvelopeDistributeFormSchema['meta'];
  storedMeta: StoredMeta;
  defaults: TGetStEmailDefaultsResponse | undefined;
};

/**
 * The meta the dialog sends: a prefilled value the user did not change is not stored on the
 * document (so a later change of the team standard still applies to it), and an emptied field
 * clears a stored value (so the default order applies).
 */
export const toStDistributeMeta = ({ formMeta, storedMeta, defaults }: ToStDistributeMetaOptions) => {
  const emailReplyTo = resolveStDialogFieldValue({
    stored: storedMeta?.emailReplyTo,
    prefill: defaults?.senderReplyTo,
    submitted: formMeta.emailReplyTo,
  });

  // Switch off: an emptied Reply To keeps the stored value, as before this change.
  const clearedReplyTo = defaults?.isReplyToSenderEnabled ? null : undefined;

  return {
    ...formMeta,
    emailReplyTo: emailReplyTo === '' ? clearedReplyTo : emailReplyTo,
    subject: resolveStDialogFieldValue({
      stored: storedMeta?.subject,
      prefill: defaults?.standardSubject,
      submitted: formMeta.subject,
    }),
    message: resolveStDialogFieldValue({
      stored: storedMeta?.message,
      prefill: defaults?.standardMessage,
      submitted: formMeta.message,
    }),
  };
};
