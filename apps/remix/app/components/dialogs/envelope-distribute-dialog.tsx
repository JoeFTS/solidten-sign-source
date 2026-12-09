import { useAnalytics } from '@documenso/lib/client-only/hooks/use-analytics';
import { useCurrentEnvelopeEditor } from '@documenso/lib/client-only/providers/envelope-editor-provider';
import { useCurrentOrganisation } from '@documenso/lib/client-only/providers/organisation';
import { DO_NOT_INVALIDATE_QUERY_ON_MUTATION } from '@documenso/lib/constants/trpc';
import { AppError } from '@documenso/lib/errors/app-error';
import { extractDocumentAuthMethods } from '@documenso/lib/utils/document-auth';
import { getContentsMissingImages, resolveEnvelopeContentLimits } from '@documenso/lib/utils/envelope-content';
import { hasOverlappingFields } from '@documenso/lib/utils/fields-overlap';
import { getRecipientsWithMissingFields } from '@documenso/lib/utils/recipients';
import { zEmail } from '@documenso/lib/utils/zod';
import { trpc, trpc as trpcReact } from '@documenso/trpc/react';
import { DocumentSendEmailMessageHelper } from '@documenso/ui/components/document/document-send-email-message-helper';
import { cn } from '@documenso/ui/lib/utils';
import { Alert, AlertDescription, AlertTitle } from '@documenso/ui/primitives/alert';
import { Button } from '@documenso/ui/primitives/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@documenso/ui/primitives/dialog';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@documenso/ui/primitives/form/form';
import { Input } from '@documenso/ui/primitives/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@documenso/ui/primitives/select';
import { SpinnerBox } from '@documenso/ui/primitives/spinner';
import { Tabs, TabsList, TabsTrigger } from '@documenso/ui/primitives/tabs';
import { Textarea } from '@documenso/ui/primitives/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@documenso/ui/primitives/tooltip';
import { useToast } from '@documenso/ui/primitives/use-toast';
import { zodResolver } from '@hookform/resolvers/zod';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { DocumentDistributionMethod, DocumentStatus, EnvelopeType } from '@prisma/client';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangleIcon, InfoIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { match } from 'ts-pattern';
import * as z from 'zod';
import { toStDistributeMeta, useStDistributeDialogDefaults } from '~/components/dialogs/st-distribute-dialog-defaults';
import {
  createDefaultScheduleSendValue,
  ScheduleSendFields,
} from '~/components/general/scheduled-send/schedule-send-fields';
import { getDistributeErrorMessage, getServerRefusalReason } from '~/utils/toast-error-messages';

export type EnvelopeDistributeDialogProps = {
  onDistribute?: () => Promise<void>;
  documentRootPath: string;
  trigger?: React.ReactNode;
};

export const ZEnvelopeDistributeFormSchema = z.object({
  meta: z.object({
    emailId: z.string().nullable(),
    emailReplyTo: z.preprocess((val) => (val === '' ? undefined : val), zEmail().optional()),
    subject: z.string(),
    message: z.string(),
    distributionMethod: z.nativeEnum(DocumentDistributionMethod).optional().default(DocumentDistributionMethod.EMAIL),
  }),
});

export type TEnvelopeDistributeFormSchema = z.infer<typeof ZEnvelopeDistributeFormSchema>;

export const EnvelopeDistributeDialog = ({
  trigger,
  documentRootPath,
  onDistribute,
}: EnvelopeDistributeDialogProps) => {
  const organisation = useCurrentOrganisation();

  const { envelope, syncEnvelope, isAutosaving, autosaveError, flushAutosave, hasUnsavedChanges, envelopeSaveFailed } =
    useCurrentEnvelopeEditor();

  const { toast } = useToast();
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const analytics = useAnalytics();

  const [isOpen, setIsOpen] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  // Solid Ten Sign: the resync could not reach the server; nothing may be sent from a copy we could not check.
  const [syncFailed, setSyncFailed] = useState(false);
  // Solid Ten Sign (F-2): why the last send was refused, shown in the dialog until the next try.
  const [refusal, setRefusal] = useState<string | null>(null);

  const { mutateAsync: distributeEnvelope } = trpcReact.envelope.distribute.useMutation();
  const { mutateAsync: scheduleSend } = trpcReact.lifecycle.scheduleSend.useMutation();
  const [scheduleSendValue, setScheduleSendValue] = useState(createDefaultScheduleSendValue);

  const form = useForm<TEnvelopeDistributeFormSchema>({
    defaultValues: {
      meta: {
        emailId: envelope.documentMeta?.emailId ?? null,
        emailReplyTo: envelope.documentMeta?.emailReplyTo || undefined,
        subject: envelope.documentMeta?.subject ?? '',
        message: envelope.documentMeta?.message ?? '',
        distributionMethod: envelope.documentMeta?.distributionMethod || DocumentDistributionMethod.EMAIL,
      },
    },
    resolver: zodResolver(ZEnvelopeDistributeFormSchema),
  });

  const {
    handleSubmit,
    setValue,
    watch,
    formState: { isSubmitting },
  } = form;

  const { data: stEmailDefaults, refetch: refetchStEmailDefaults } = useStDistributeDialogDefaults({
    envelope,
    form,
    isOpen,
  });

  // Solid Ten Sign: once a waiting title change is stored, show the subject built from it.
  useEffect(() => {
    if (isOpen && !envelopeSaveFailed) {
      void refetchStEmailDefaults();
    }
  }, [envelopeSaveFailed]);

  const { data: emailData, isLoading: isLoadingEmails } = trpc.enterprise.organisation.email.find.useQuery(
    {
      organisationId: organisation.id,
      perPage: 100,
    },
    {
      ...DO_NOT_INVALIDATE_QUERY_ON_MUTATION,
    },
  );

  const emails = emailData?.data || [];

  const distributionMethod = watch('meta.distributionMethod');

  const recipientsWithIndex = useMemo(
    () =>
      envelope.recipients.map((recipient, index) => ({
        ...recipient,
        index,
      })),
    [envelope.recipients],
  );

  const recipientsMissingSignatureFields = useMemo(
    () => getRecipientsWithMissingFields(recipientsWithIndex, envelope.fields),
    [recipientsWithIndex, envelope.fields],
  );

  /**
   * List of recipients who must have an email due to having auth enabled.
   */
  const recipientsMissingRequiredEmail = useMemo(() => {
    return recipientsWithIndex.filter((recipient) => {
      const auth = extractDocumentAuthMethods({
        documentAuth: envelope.authOptions,
        recipientAuth: recipient.authOptions,
      });

      return (auth.recipientAccessAuthRequired || auth.recipientActionAuthRequired) && !recipient.email;
    });
  }, [recipientsWithIndex, envelope.authOptions]);

  /**
   * Whether any fields significantly overlap each other. This is surfaced as a
   * non-blocking warning since overlapping fields still allow sending, but can
   * complicate the signing process or cause fields to behave unexpectedly.
   */
  const hasOverlappingEnvelopeFields = useMemo(
    () =>
      hasOverlappingFields(
        envelope.fields.map((field) => ({
          id: field.id,
          envelopeItemId: field.envelopeItemId,
          page: field.page,
          positionX: Number(field.positionX),
          positionY: Number(field.positionY),
          width: Number(field.width),
          height: Number(field.height),
        })),
      ),
    [envelope.fields],
  );

  const contentsMissingImages = useMemo(() => getContentsMissingImages(envelope.contents), [envelope.contents]);

  // An envelope can exceed the plan's content limit without being edited, e.g.
  // after the plan was lowered, so it is reported here rather than failing the send.
  const contentLimits = useMemo(
    () =>
      resolveEnvelopeContentLimits(
        envelope.contents.map((content) => content.contentMeta.type),
        organisation.organisationClaim,
      ),
    [envelope.contents, organisation.organisationClaim],
  );

  const invalidEnvelopeCode = useMemo(() => {
    if (recipientsMissingSignatureFields.length > 0) {
      return 'MISSING_SIGNATURES';
    }

    if (envelope.recipients.length === 0) {
      return 'MISSING_RECIPIENTS';
    }

    if (recipientsMissingRequiredEmail.length > 0) {
      return 'MISSING_REQUIRED_EMAIL';
    }

    if (contentsMissingImages.length > 0) {
      return 'MISSING_CONTENT_IMAGES';
    }

    if (contentLimits.isContentLimitExceeded) {
      return 'ENVELOPE_CONTENT_LIMIT_EXCEEDED';
    }

    if (contentLimits.isImageLimitExceeded) {
      return 'ENVELOPE_CONTENT_IMAGE_LIMIT_EXCEEDED';
    }

    return null;
  }, [
    envelope.recipients,
    recipientsMissingRequiredEmail,
    recipientsMissingSignatureFields,
    contentsMissingImages,
    contentLimits,
  ]);

  const isScheduling = scheduleSendValue.isEnabled && distributionMethod === DocumentDistributionMethod.EMAIL;

  const onFormSubmit = async ({ meta: formMeta }: TEnvelopeDistributeFormSchema) => {
    setRefusal(null);

    // Solid Ten Sign: never send (or schedule) with settings that are not stored yet. The document
    // would go out with the last stored title, access rule and Confidential option.
    await flushAutosave();

    if (hasUnsavedChanges()) {
      setRefusal(
        t`Some changes are not saved yet, so the document was not sent. Sign keeps trying to save them. Send again when "Sync failed" is gone.`,
      );

      return;
    }

    const meta = toStDistributeMeta({ formMeta, storedMeta: envelope.documentMeta, defaults: stEmailDefaults });

    try {
      if (isScheduling) {
        await scheduleSend({ envelopeId: envelope.id, meta, ...scheduleSendValue });
        await navigate(documentRootPath);

        toast({ title: t`Document scheduled`, description: t`It stays a draft until it is sent.`, duration: 5000 });
        setIsOpen(false);

        return;
      }

      await distributeEnvelope({ envelopeId: envelope.id, meta });

      await onDistribute?.();

      let redirectPath = `${documentRootPath}/${envelope.id}`;

      if (meta.distributionMethod === DocumentDistributionMethod.NONE) {
        redirectPath += '?action=copy-links';
      }

      await navigate(redirectPath);

      toast({
        title: t`Envelope distributed`,
        description: t`Your envelope has been distributed successfully.`,
        duration: 5000,
      });

      setIsOpen(false);
    } catch (err) {
      const error = AppError.parseError(err);

      analytics.captureException(err, {
        source: 'editor',
        location: 'distribute_document',
        envelopeId: envelope.id,
      });

      if (isScheduling) {
        setRefusal(error.message);
        toast({ title: t`Could not schedule the document`, description: error.message, variant: 'destructive' });

        return;
      }

      const errorMessage = getDistributeErrorMessage(error.code);
      const reason = getServerRefusalReason(error) ?? i18n._(errorMessage.description);

      // Shown in the dialog too (it stays open), so the reason is not lost when the toast goes.
      setRefusal(reason);

      toast({
        title: i18n._(errorMessage.title),
        description: reason,
        variant: 'destructive',
        duration: 7500,
      });
    }
  };

  const handleSync = async () => {
    if (isSyncing) {
      return;
    }

    setIsSyncing(true);
    setSyncFailed(false);

    try {
      await syncEnvelope();
    } catch (err) {
      console.error(err);
      setSyncFailed(true);
    }

    setIsSyncing(false);
  };

  useEffect(() => {
    setRefusal(null);
    setSyncFailed(false);

    // Default the distribution method tab to the envelope's configured setting.
    if (isOpen && envelope.documentMeta) {
      setValue('meta.distributionMethod', envelope.documentMeta.distributionMethod);
    }

    // Resync the whole envelope if the envelope is mid saving.
    if (isOpen && (isAutosaving || autosaveError)) {
      void handleSync();
    }
  }, [isOpen]);

  if (envelope.status !== DocumentStatus.DRAFT || envelope.type !== EnvelopeType.DOCUMENT) {
    return null;
  }

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>

      <DialogContent className="max-w-md" hideClose>
        <DialogHeader>
          <DialogTitle>
            <Trans>Send Document</Trans>
          </DialogTitle>

          <DialogDescription>
            <Trans>Recipients will be able to sign the document once sent</Trans>
          </DialogDescription>
        </DialogHeader>

        {!invalidEnvelopeCode || isSyncing ? (
          <Form {...form}>
            <form onSubmit={handleSubmit(onFormSubmit)}>
              <fieldset disabled={isSubmitting}>
                {hasOverlappingEnvelopeFields && (
                  <Alert variant="warning" className="mb-4 flex flex-row items-start gap-3">
                    <AlertTriangleIcon className="mt-0.5 h-5 w-5 flex-shrink-0" />

                    <div className="flex flex-col gap-1">
                      <AlertTitle>
                        <Trans>Overlapping fields detected</Trans>
                      </AlertTitle>
                      <AlertDescription>
                        <Trans>
                          Some fields are placed on top of each other. This may complicate the signing process or cause
                          fields to not work as expected.
                        </Trans>
                      </AlertDescription>
                    </div>
                  </Alert>
                )}

                <Tabs
                  onValueChange={(value) =>
                    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
                    setValue('meta.distributionMethod', value as DocumentDistributionMethod)
                  }
                  value={distributionMethod}
                  className="mb-2"
                >
                  <TabsList className="w-full">
                    <TabsTrigger className="w-full" value={DocumentDistributionMethod.EMAIL}>
                      <Trans>Email</Trans>
                    </TabsTrigger>
                    <TabsTrigger className="w-full" value={DocumentDistributionMethod.NONE}>
                      <Trans>None</Trans>
                    </TabsTrigger>
                  </TabsList>
                </Tabs>

                <div
                  className={cn('min-h-72', {
                    'min-h-[23rem]': organisation.organisationClaim.flags.emailDomains,
                  })}
                >
                  <AnimatePresence initial={false} mode="wait">
                    {isSyncing ? (
                      <motion.div
                        key={'Flushing'}
                        initial={{ opacity: 0, y: 5 }}
                        animate={{ opacity: 1, y: 0, transition: { duration: 0.3 } }}
                        exit={{ opacity: 0, transition: { duration: 0.15 } }}
                      >
                        <SpinnerBox spinnerProps={{ size: 'sm' }} className="h-72" />
                      </motion.div>
                    ) : distributionMethod === DocumentDistributionMethod.EMAIL ? (
                      <motion.div
                        key={'Emails'}
                        initial={{ opacity: 0, y: 5 }}
                        animate={{ opacity: 1, y: 0, transition: { duration: 0.3 } }}
                        exit={{ opacity: 0, transition: { duration: 0.15 } }}
                      >
                        <Form {...form}>
                          <fieldset
                            className="mt-2 flex flex-col gap-y-4 rounded-lg"
                            disabled={form.formState.isSubmitting}
                          >
                            {organisation.organisationClaim.flags.emailDomains && (
                              <FormField
                                control={form.control}
                                name="meta.emailId"
                                render={({ field }) => (
                                  <FormItem>
                                    <FormLabel>
                                      <Trans>Email Sender</Trans>
                                    </FormLabel>
                                    <FormControl>
                                      <Select
                                        {...field}
                                        value={field.value === null ? '-1' : field.value}
                                        onValueChange={(value) => field.onChange(value === '-1' ? null : value)}
                                      >
                                        <SelectTrigger loading={isLoadingEmails} className="bg-background">
                                          <SelectValue />
                                        </SelectTrigger>

                                        <SelectContent>
                                          {emails.map((email) => (
                                            <SelectItem key={email.id} value={email.id}>
                                              {email.email}
                                            </SelectItem>
                                          ))}

                                          <SelectItem value={'-1'}>Solid Ten Sign</SelectItem>
                                        </SelectContent>
                                      </Select>
                                    </FormControl>

                                    <FormMessage />
                                  </FormItem>
                                )}
                              />
                            )}

                            <FormField
                              control={form.control}
                              name="meta.emailReplyTo"
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>
                                    <Trans>
                                      Reply To Email <span className="text-muted-foreground">(Optional)</span>
                                    </Trans>
                                  </FormLabel>

                                  <FormControl>
                                    <Input {...field} maxLength={254} />
                                  </FormControl>

                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            <FormField
                              control={form.control}
                              name="meta.subject"
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>
                                    <Trans>
                                      Subject <span className="text-muted-foreground">(Optional)</span>
                                    </Trans>
                                  </FormLabel>

                                  <FormControl>
                                    <Input
                                      {...field}
                                      maxLength={255}
                                      placeholder={stEmailDefaults?.standardSubject || stEmailDefaults?.builtInSubject}
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />

                            <FormField
                              control={form.control}
                              name="meta.message"
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel className="flex flex-row items-center">
                                    <Trans>
                                      Message <span className="text-muted-foreground">(Optional)</span>
                                    </Trans>
                                    <Tooltip>
                                      <TooltipTrigger type="button">
                                        <InfoIcon className="mx-2 h-4 w-4" />
                                      </TooltipTrigger>
                                      <TooltipContent className="p-4 text-muted-foreground">
                                        <DocumentSendEmailMessageHelper />
                                      </TooltipContent>
                                    </Tooltip>
                                  </FormLabel>

                                  <FormControl>
                                    <Textarea
                                      className="mt-2 h-16 resize-none bg-background"
                                      {...field}
                                      maxLength={5000}
                                      placeholder={stEmailDefaults?.standardMessage || stEmailDefaults?.builtInMessage}
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </fieldset>
                        </Form>
                      </motion.div>
                    ) : distributionMethod === DocumentDistributionMethod.NONE ? (
                      <motion.div
                        key={'Links'}
                        initial={{ opacity: 0, y: 5 }}
                        animate={{ opacity: 1, y: 0, transition: { duration: 0.3 } }}
                        exit={{ opacity: 0, transition: { duration: 0.15 } }}
                        className="min-h-60 rounded-lg border"
                      >
                        <div className="py-24 text-center text-muted-foreground text-sm">
                          <p>
                            <Trans>We won't send anything to notify recipients.</Trans>
                          </p>

                          <p className="mt-2">
                            <Trans>
                              We will generate signing links for you, which you can send to the recipients through your
                              method of choice.
                            </Trans>
                          </p>
                        </div>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </div>

                {distributionMethod === DocumentDistributionMethod.EMAIL && envelope.internalVersion === 2 && (
                  <ScheduleSendFields
                    value={scheduleSendValue}
                    onChange={setScheduleSendValue}
                    disabled={isSubmitting}
                  />
                )}

                {refusal && (
                  <Alert variant="destructive" data-testid="envelope-distribute-error">
                    <AlertTitle>
                      <Trans>The document was not sent</Trans>
                    </AlertTitle>
                    <AlertDescription>{refusal}</AlertDescription>
                  </Alert>
                )}

                {syncFailed && !isSyncing && (
                  <Alert variant="warning" data-testid="envelope-distribute-sync-failed">
                    <AlertDescription>
                      <Trans>
                        We could not reach the server, so we cannot check that all your changes are saved. Close
                        this window and try again in a moment.
                      </Trans>
                    </AlertDescription>
                  </Alert>
                )}

                {envelopeSaveFailed && !isSyncing && (
                  <Alert variant="warning" data-testid="envelope-distribute-unsaved">
                    <AlertDescription>
                      <Trans>
                        Some changes are not saved yet. Sign keeps trying to save them. You can send once they are
                        saved.
                      </Trans>
                    </AlertDescription>
                  </Alert>
                )}

                <DialogFooter>
                  <DialogClose asChild>
                    <Button type="button" variant="secondary" disabled={isSubmitting}>
                      <Trans>Cancel</Trans>
                    </Button>
                  </DialogClose>

                  <Button loading={isSubmitting} disabled={isSyncing || envelopeSaveFailed || syncFailed} type="submit">
                    {isScheduling ? (
                      <Trans>Schedule</Trans>
                    ) : distributionMethod === DocumentDistributionMethod.EMAIL ? (
                      <Trans>Send</Trans>
                    ) : (
                      <Trans>Generate Links</Trans>
                    )}
                  </Button>
                </DialogFooter>
              </fieldset>
            </form>
          </Form>
        ) : (
          <>
            <Alert variant="warning">
              {match(invalidEnvelopeCode)
                .with('MISSING_RECIPIENTS', () => (
                  <AlertDescription>
                    <Trans>You need at least one recipient to send a document</Trans>
                  </AlertDescription>
                ))
                .with('MISSING_SIGNATURES', () => (
                  <AlertDescription>
                    <Trans>The following signers are missing signature fields:</Trans>

                    <ul className="mt-1 ml-2 list-inside list-disc">
                      {recipientsMissingSignatureFields.map((recipient) => (
                        <li key={recipient.id}>
                          {recipient.email || recipient.name || t`Recipient ${recipient.index + 1}`}
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                ))
                .with('MISSING_REQUIRED_EMAIL', () => (
                  <AlertDescription>
                    <Trans>The following recipients require an email address:</Trans>

                    <ul className="mt-1 ml-2 list-inside list-disc">
                      {recipientsMissingRequiredEmail.map((recipient) => (
                        <li key={recipient.id}>
                          {recipient.email || recipient.name || t`Recipient ${recipient.index + 1}`}
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                ))
                .with('MISSING_CONTENT_IMAGES', () => (
                  <AlertDescription>
                    <Plural
                      value={contentsMissingImages.length}
                      one="An image content has no image. Upload an image for it, or remove it."
                      other="# image contents have no image. Upload an image for each, or remove them."
                    />
                  </AlertDescription>
                ))
                .with('ENVELOPE_CONTENT_LIMIT_EXCEEDED', () => (
                  <AlertDescription>
                    <Plural
                      value={contentLimits.contentLimit}
                      one="This envelope cannot have more than # content item. Remove some, or contact support if you need more."
                      other="This envelope cannot have more than # content items. Remove some, or contact support if you need more."
                    />
                  </AlertDescription>
                ))
                .with('ENVELOPE_CONTENT_IMAGE_LIMIT_EXCEEDED', () => (
                  <AlertDescription>
                    <Plural
                      value={contentLimits.imageLimit}
                      one="This envelope cannot have more than # image content item. Remove some, or contact support if you need more."
                      other="This envelope cannot have more than # image content items. Remove some, or contact support if you need more."
                    />
                  </AlertDescription>
                ))
                .exhaustive()}
            </Alert>

            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="secondary">
                  <Trans>Close</Trans>
                </Button>
              </DialogClose>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};
