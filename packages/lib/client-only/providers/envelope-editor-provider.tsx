import { IS_INSTANCE_CSC_MODE } from '@documenso/lib/constants/app';
import { DO_NOT_INVALIDATE_QUERY_ON_MUTATION } from '@documenso/lib/constants/trpc';
import {
  DEFAULT_EDITOR_CONFIG,
  type EnvelopeEditorConfig,
  type TEditorEnvelope,
} from '@documenso/lib/types/envelope-editor';
import { trpc } from '@documenso/trpc/react';
import type { TSetEnvelopeFieldsResponse } from '@documenso/trpc/server/envelope-router/set-envelope-fields.types';
import type {
  TSetEnvelopeRecipientsRequest,
  TSetEnvelopeRecipientsResponse,
} from '@documenso/trpc/server/envelope-router/set-envelope-recipients.types';
import type { TUpdateEnvelopeRequest } from '@documenso/trpc/server/envelope-router/update-envelope.types';
import type { TRecipientColor } from '@documenso/ui/lib/recipient-colors';
import { getRecipientColor } from '@documenso/ui/lib/recipient-colors';
import { useToast } from '@documenso/ui/primitives/use-toast';
import { useLingui } from '@lingui/react/macro';
import { EnvelopeType, Prisma, ReadStatus, SendStatus, SigningStatus } from '@prisma/client';
import type React from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useSearchParams } from 'react-router';
import { AppError, AppErrorCode } from '../../errors/app-error';
import type { TDocumentEmailSettings } from '../../types/document-email';
import { PRESIGNED_ENVELOPE_CONTENT_ID_PREFIX } from '../../utils/embed-config';
import { formatDocumentsPath, formatTemplatesPath } from '../../utils/teams';
import { useAnalytics } from '../hooks/use-analytics';
import type { TLocalContent } from '../hooks/use-editor-contents';
import { useEditorContents } from '../hooks/use-editor-contents';
import type { TLocalField } from '../hooks/use-editor-fields';
import { useEditorFields } from '../hooks/use-editor-fields';
import { useEditorRecipients } from '../hooks/use-editor-recipients';
import { useEnvelopeAutosave } from '../hooks/use-envelope-autosave';

export type EnvelopeEditorStep = 'upload' | 'addFields' | 'preview';

export type EnvelopeEditorTab = 'fields' | 'contents';

type UpdateEnvelopePayload = Pick<TUpdateEnvelopeRequest, 'data' | 'meta'>;

/** Solid Ten Sign: message of the error updateEnvelopeAsync throws when the change is kept for a retry. */
export const ENVELOPE_UPDATE_NOT_SAVED_YET = 'ENVELOPE_UPDATE_NOT_SAVED_YET';

/** Solid Ten Sign: message of the error syncEnvelope throws when the server could not be reached. */
export const ENVELOPE_RELOAD_FAILED = 'ENVELOPE_RELOAD_FAILED';

type SetRecipientsPayload = (TSetEnvelopeRecipientsRequest['recipients'][number] & {
  /**
   * Stable client-side key for the signer row, echoed to the server as
   * `clientId` so newly created recipients can adopt their server-assigned id.
   */
  formId?: string;
})[];

type EnvelopeEditorProviderValue = {
  editorConfig: EnvelopeEditorConfig;

  envelope: TEditorEnvelope;

  isEmbedded: boolean;
  isDocument: boolean;
  isTemplate: boolean;
  /**
   * Whether the instance is running in CSC (Cloud Signature Consortium) mode.
   * Components can branch on this for any additional CSC-only UI gating
   * beyond the overrides already baked into `editorConfig`.
   */
  isCscMode: boolean;

  setLocalEnvelope: (localEnvelope: Partial<TEditorEnvelope>) => void;
  updateEnvelope: (envelopeUpdates: UpdateEnvelopePayload) => void;
  updateEnvelopeAsync: (envelopeUpdates: UpdateEnvelopePayload) => Promise<void>;
  setRecipientsDebounced: (recipients: SetRecipientsPayload) => void;
  setRecipientsAsync: (recipients: SetRecipientsPayload) => Promise<void>;

  getRecipientColorKey: (recipientId: number) => TRecipientColor;

  editorFields: ReturnType<typeof useEditorFields>;
  editorContents: ReturnType<typeof useEditorContents>;
  editorRecipients: ReturnType<typeof useEditorRecipients>;

  selectedEditorTab: EnvelopeEditorTab;
  setSelectedEditorTab: (tab: EnvelopeEditorTab) => void;

  /**
   * The canvas drops its selection while this is set, so nothing floating
   * over the page (the transformer, the action bar) sits under the
   * placement click.
   */
  isPlacingItem: boolean;
  setIsPlacingItem: (isPlacingItem: boolean) => void;

  isAutosaving: boolean;
  flushAutosave: () => Promise<TEditorEnvelope>;
  autosaveError: boolean;
  /**
   * Solid Ten Sign: true while any change is not stored yet (a failed save or a change waiting for
   * its retry). Read at the moment of the call, not from the last render.
   */
  hasUnsavedChanges: () => boolean;
  /** Solid Ten Sign: true while a title or settings change failed and waits for its retry. */
  hasFailedChanges: () => boolean;
  /** Solid Ten Sign: the same as hasFailedChanges(), as state for rendering (the Send button). */
  envelopeSaveFailed: boolean;
  resetForms: () => void;

  relativePath: {
    basePath: string;
    envelopePath: string;
    editorPath: string;
    documentRootPath: string;
    templateRootPath: string;
  };

  navigateToStep: (step: EnvelopeEditorStep) => void;
  syncEnvelope: () => Promise<void>;

  registerExternalFlush: (key: string, flush: () => Promise<void>) => () => void;
  registerPendingMutation: (promise: Promise<unknown>) => void;

  organisationEmails?: { id: string; email: string }[];
};

interface EnvelopeEditorProviderProps {
  children: React.ReactNode;
  editorConfig?: EnvelopeEditorConfig;
  initialEnvelope: TEditorEnvelope;
  organisationEmails?: { id: string; email: string }[];
}

const EnvelopeEditorContext = createContext<EnvelopeEditorProviderValue | null>(null);

export const useCurrentEnvelopeEditor = () => {
  const context = useContext(EnvelopeEditorContext);

  if (!context) {
    throw new Error('useCurrentEnvelopeEditor must be used within a EnvelopeEditorProvider');
  }

  return context;
};

export const EnvelopeEditorProvider = ({
  children,
  editorConfig: providedEditorConfig = DEFAULT_EDITOR_CONFIG,
  initialEnvelope,
  organisationEmails,
}: EnvelopeEditorProviderProps) => {
  const { t } = useLingui();
  const { toast } = useToast();
  const analytics = useAnalytics();

  const [_searchParams, setSearchParams] = useSearchParams();

  /**
   * The envelope is kept in a ref-backed external store instead of useState so
   * that async consumers (debounced autosave callbacks, flushAutosave, resetForms)
   * can synchronously read the latest value via `getEnvelope`.
   *
   * React subscribes to the store through useSyncExternalStore, keeping renders in
   * sync without maintaining a separate copy of the state.
   */
  const envelopeStoreRef = useRef(initialEnvelope);
  const envelopeStoreSubscribersRef = useRef(new Set<() => void>());

  const subscribeToEnvelopeStore = useCallback((onStoreChange: () => void) => {
    envelopeStoreSubscribersRef.current.add(onStoreChange);

    return () => {
      envelopeStoreSubscribersRef.current.delete(onStoreChange);
    };
  }, []);

  const getEnvelope = useCallback(() => envelopeStoreRef.current, []);

  const setEnvelope = useCallback((action: React.SetStateAction<TEditorEnvelope>) => {
    const next = typeof action === 'function' ? action(envelopeStoreRef.current) : action;

    envelopeStoreRef.current = next;

    for (const onStoreChange of envelopeStoreSubscribersRef.current) {
      onStoreChange();
    }
  }, []);

  const envelope = useSyncExternalStore(subscribeToEnvelopeStore, getEnvelope, getEnvelope);

  // Solid Ten Sign: one error flag per autosave. A later successful save of something else (e.g. a field)
  // used to clear the banner while a failed title or settings change was still unsaved.
  const [saverErrors, setSaverErrors] = useState<Record<'recipients' | 'fields' | 'contents' | 'envelope', boolean>>({
    recipients: false,
    fields: false,
    contents: false,
    envelope: false,
  });

  const saverErrorsRef = useRef<Record<'recipients' | 'fields' | 'contents' | 'envelope', boolean>>({
    recipients: false,
    fields: false,
    contents: false,
    envelope: false,
  });

  const setSaverError = useCallback((saver: 'recipients' | 'fields' | 'contents' | 'envelope', failed: boolean) => {
    saverErrorsRef.current = { ...saverErrorsRef.current, [saver]: failed };
    setSaverErrors((prev) => (prev[saver] === failed ? prev : { ...prev, [saver]: failed }));
  }, []);

  const autosaveError = Object.values(saverErrors).some(Boolean);

  const [isPlacingItem, setIsPlacingItem] = useState(false);

  const isCscMode = IS_INSTANCE_CSC_MODE();

  /**
   * CSC-mode overrides applied on top of any caller-supplied editor config.
   * TSP envelopes are forced SEQUENTIAL at send-time and the sign path has no
   * nextSigner dictation; the assistant role's pre-fill semantics don't map
   * onto each recipient signing their own complete PDF state. Hide all three
   * up-front so authors don't pick options that would get silently coerced.
   */
  const editorConfig = useMemo<EnvelopeEditorConfig>(() => {
    if (!isCscMode || !providedEditorConfig.recipients) {
      return providedEditorConfig;
    }

    return {
      ...providedEditorConfig,
      recipients: {
        ...providedEditorConfig.recipients,
        allowConfigureSigningOrder: false,
        allowConfigureDictateNextSigner: false,
        allowAssistantRole: false,
      },
    };
  }, [isCscMode, providedEditorConfig]);

  const [selectedEditorTab, setSelectedEditorTab] = useState<EnvelopeEditorTab>('fields');

  const externalFlushCallbacksRef = useRef<Map<string, () => Promise<void>>>(new Map());
  const pendingMutationsRef = useRef<Set<Promise<unknown>>>(new Set());

  /**
   * Server-assigned ids for signers created during this session, keyed by
   * their stable formId. The recipients form only learns real ids on a form
   * reset (step navigation), so this map bridges the gap between autosaves.
   */
  const recipientIdByFormIdRef = useRef<Map<string, number>>(new Map());

  /**
   * Merges known server-assigned ids into the outgoing payload. Without
   * this, a newly created signer (id-less in the form until the next form
   * reset) would be deleted and recreated on every autosave — churning ids,
   * signing tokens and the audit log. The formId doubles as the `clientId`
   * echoed back by the server.
   */
  const withKnownRecipientIds = (localRecipients: SetRecipientsPayload) =>
    localRecipients.map((recipient) => ({
      ...recipient,
      id: recipient.id ?? (recipient.formId ? recipientIdByFormIdRef.current.get(recipient.formId) : undefined),
      clientId: recipient.formId,
    }));

  /**
   * Records the ids of newly created recipients from the save response. A
   * ref — rather than writing ids back into the form — is deliberate: the
   * response can land mid interaction, and a form write here re-renders the
   * signer rows, which breaks an in-progress recipient drag.
   */
  const rememberCreatedRecipientIds = (recipients: TSetEnvelopeRecipientsResponse['data']) => {
    for (const recipient of recipients) {
      if (recipient.clientId) {
        recipientIdByFormIdRef.current.set(recipient.clientId, recipient.id);
      }
    }
  };

  const registerExternalFlush = useCallback((key: string, flush: () => Promise<void>) => {
    externalFlushCallbacksRef.current.set(key, flush);

    return () => {
      externalFlushCallbacksRef.current.delete(key);
    };
  }, []);

  const registerPendingMutation = useCallback((promise: Promise<unknown>) => {
    pendingMutationsRef.current.add(promise);

    void promise.finally(() => {
      pendingMutationsRef.current.delete(promise);
    });
  }, []);

  const isEmbedded = editorConfig.embedded !== undefined;

  const editorFields = useEditorFields({
    envelope,
    handleFieldsUpdate: (getFields) => setFieldsDebounced(getFields),
  });

  const editorContents = useEditorContents({
    envelope,
    handleContentsUpdate: (getContents) => setContentsDebounced(getContents),
  });

  const editorRecipients = useEditorRecipients({
    envelope,
  });

  const setRecipientsMutation = trpc.envelope.recipient.set.useMutation();
  const setFieldsMutation = trpc.envelope.field.set.useMutation();
  const setContentsMutation = trpc.envelope.content.set.useMutation();
  const updateEnvelopeMutation = trpc.envelope.update.useMutation();

  /**
   * Handles debouncing the recipients updates to the server.
   *
   * Will set the local envelope recipients and fields after the update is complete.
   */
  const {
    triggerSave: setRecipientsDebounced,
    flush: flushSetRecipients,
    isPending: isRecipientsMutationPending,
  } = useEnvelopeAutosave(async (localRecipients: SetRecipientsPayload) => {
    try {
      let recipients: TEditorEnvelope['recipients'] = [];

      const currentEnvelope = getEnvelope();

      if (!isEmbedded) {
        const response = await setRecipientsMutation.mutateAsync({
          envelopeId: currentEnvelope.id,
          envelopeType: currentEnvelope.type,
          recipients: withKnownRecipientIds(localRecipients),
        });

        recipients = response.data;

        rememberCreatedRecipientIds(response.data);
      } else {
        recipients = mapLocalRecipientsToRecipients({ envelope: currentEnvelope, localRecipients });
      }

      setEnvelope((prev) => ({
        ...prev,
        recipients,
        fields: prev.fields.filter((field) => recipients.some((recipient) => recipient.id === field.recipientId)),
      }));

      // Reset the local fields to ensure deleted recipient fields are removed.
      editorFields.resetForm(getEnvelope().fields);

      setSaverError('recipients', false);
    } catch (err) {
      console.error(err);

      analytics.captureException(err, {
        source: isEmbedded ? 'embed' : 'editor',
        location: 'autosave_recipients',
        envelopeId: envelope.id,
      });

      setSaverError('recipients', true);

      toast({
        title: t`Save failed`,
        description: t`We encountered an error while attempting to save your changes. Your changes cannot be saved at this time.`,
        variant: 'destructive',
        duration: 7500,
      });
    }
  }, 1000);

  const setRecipientsAsync = async (localRecipients: SetRecipientsPayload) => {
    setRecipientsDebounced(localRecipients);
    await flushSetRecipients();
  };

  /**
   * Handles debouncing the fields updates to the server.
   *
   * Will set the local envelope fields after the update is complete.
   */
  const {
    triggerSave: setFieldsDebounced,
    flush: flushSetFields,
    isPending: isFieldsMutationPending,
  } = useEnvelopeAutosave(async (localFields: TLocalField[]) => {
    try {
      let fields: TSetEnvelopeFieldsResponse['data'] = [];

      const currentEnvelope = getEnvelope();

      if (!isEmbedded) {
        const response = await setFieldsMutation.mutateAsync({
          envelopeId: currentEnvelope.id,
          envelopeType: currentEnvelope.type,
          fields: localFields,
        });

        fields = response.data;
      } else {
        fields = mapLocalFieldsToFields({ envelope: currentEnvelope, localFields });
      }

      setEnvelope((prev) => ({
        ...prev,
        fields,
      }));

      setSaverError('fields', false);

      // Insert the IDs into the local fields.
      fields.forEach((field) => {
        const localField = localFields.find((localField) => localField.formId === field.formId);

        if (localField && !localField.id) {
          localField.id = field.id;

          editorFields.setFieldId(localField.formId, field.id);
        }
      });
    } catch (err) {
      console.error(err);

      analytics.captureException(err, {
        source: isEmbedded ? 'embed' : 'editor',
        location: 'autosave_fields',
        envelopeId: envelope.id,
      });

      // Solid Ten Sign (P-4): a refusal with a plain reason (for example the change would break the
      // direct link) shows that reason, and the editor goes back to the fields the server holds,
      // so the next save does not fail again.
      const appError = AppError.parseError(err);

      if (appError.code === AppErrorCode.MISSING_SIGNATURE_FIELD && appError.message) {
        editorFields.resetForm(getEnvelope().fields);
        setSaverError('fields', false);

        toast({
          title: t`Not saved`,
          description: appError.message,
          variant: 'destructive',
          duration: 10000,
        });

        return;
      }

      setSaverError('fields', true);

      toast({
        title: t`Save failed`,
        description: t`We encountered an error while attempting to save your changes. Your changes cannot be saved at this time.`,
        variant: 'destructive',
        duration: 7500,
      });
    }
  }, 2000);

  const setFieldsAsync = async (localFields: TLocalField[]) => {
    setFieldsDebounced(localFields);
    await flushSetFields();
  };

  const {
    triggerSave: setContentsDebounced,
    flush: flushSetContents,
    isPending: isContentsMutationPending,
  } = useEnvelopeAutosave(async (localContents: TLocalContent[]) => {
    try {
      let contents: TEditorEnvelopeContentWithFormId[] = [];

      const currentEnvelope = getEnvelope();

      if (!isEmbedded) {
        const response = await setContentsMutation.mutateAsync({
          envelopeId: currentEnvelope.id,
          contents: localContents.map((content) => ({
            id: content.id,
            formId: content.formId,
            envelopeItemId: content.envelopeItemId,
            contentMeta: content.contentMeta,
            dataContentId: content.dataContentId,
          })),
        });

        contents = response.data;
      } else {
        contents = mapLocalContentsToContents({ envelope: currentEnvelope, localContents });
      }

      setEnvelope((prev) => ({
        ...prev,
        contents,
      }));

      setSaverError('contents', false);

      contents.forEach((content) => {
        const localContent = localContents.find((localContent) => localContent.formId === content.formId);

        if (!localContent) {
          return;
        }

        editorContents.setContentPersistedIds(
          localContent.formId,
          { id: content.id, dataContentId: content.dataContentId },
          localContent.dataContentId,
        );
      });
    } catch (err) {
      console.error(err);

      analytics.captureException(err, {
        source: isEmbedded ? 'embed' : 'editor',
        location: 'autosave_contents',
        envelopeId: envelope.id,
      });

      setSaverError('contents', true);

      toast({
        title: t`Save failed`,
        description: t`We encountered an error while attempting to save your changes. Your changes cannot be saved at this time.`,
        variant: 'destructive',
        duration: 7500,
      });
    }
  }, 2000);

  /**
   * Handles debouncing the envelope updates to the server.
   *
   * Will set the local envelope after the update is complete.
   */
  /**
   * Solid Ten Sign: callers send partial changes (only the title, only the signing order, ...).
   * The autosave keeps one pending save, so two changes within the debounce used to replace each
   * other and the first was never stored. Changes are now merged here, and the merged change is
   * taken when the save is sent, so every change made before the send is in it.
   *
   * A change whose save fails is put back (under any newer change) and retried, with a growing
   * wait, until it is stored or the next change carries it. It is never dropped.
   */
  const pendingEnvelopeUpdateRef = useRef<UpdateEnvelopePayload | null>(null);
  const envelopeUpdateFailedRef = useRef(false);
  const envelopeSaveInFlightRef = useRef(false);
  const editorUnmountedRef = useRef(false);
  const envelopeRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const envelopeRetryCountRef = useRef(0);

  const mergeEnvelopeUpdates = (
    older: UpdateEnvelopePayload | null,
    newer: UpdateEnvelopePayload | null,
  ): UpdateEnvelopePayload | null => {
    if (!older) {
      return newer;
    }

    if (!newer) {
      return older;
    }

    return {
      data: older.data || newer.data ? { ...older.data, ...newer.data } : undefined,
      meta: older.meta || newer.meta ? { ...older.meta, ...newer.meta } : undefined,
    };
  };

  /**
   * Solid Ten Sign: apply a (partial) change to the editor's copy of the envelope. A partial change
   * (e.g. only the title) must not blank the access rules or the email settings in that copy; the
   * settings dialog reads that copy and would save it back.
   */
  const applyEnvelopeUpdateLocally = (prev: TEditorEnvelope, { data, meta }: UpdateEnvelopePayload): TEditorEnvelope => {
    const hasAuthUpdate = !!data && ('globalAccessAuth' in data || 'globalActionAuth' in data);
    const hasEmailSettingsUpdate = !!meta && 'emailSettings' in meta;

    return {
      ...prev,
      ...data,
      authOptions: hasAuthUpdate
        ? {
            globalAccessAuth: data?.globalAccessAuth || [],
            globalActionAuth: data?.globalActionAuth || [],
          }
        : prev.authOptions,
      documentMeta: {
        ...prev.documentMeta,
        ...meta,
        emailSettings: hasEmailSettingsUpdate
          ? // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
            ((meta?.emailSettings || null) as unknown as TDocumentEmailSettings | null)
          : prev.documentMeta.emailSettings,
      },
    } as TEditorEnvelope;
  };

  const clearEnvelopeRetry = () => {
    if (envelopeRetryTimerRef.current) {
      clearTimeout(envelopeRetryTimerRef.current);
      envelopeRetryTimerRef.current = null;
    }
  };

  const {
    triggerSave: updateEnvelopeDebounced,
    flush: flushUpdateEnvelope,
    isPending: isEnvelopeMutationPending,
  } = useEnvelopeAutosave(async ({ data, meta }: UpdateEnvelopePayload) => {
    // Solid Ten Sign: nothing left to save (the merged change was already sent by an earlier loop).
    if (!data && !meta) {
      return;
    }

    envelopeSaveInFlightRef.current = true;

    try {
      const response = !isEmbedded
        ? await updateEnvelopeMutation.mutateAsync({
            envelopeId: getEnvelope().id,
            data,
            meta,
          })
        : {};

      setEnvelope((prev) => ({ ...applyEnvelopeUpdateLocally(prev, { data, meta }), ...response }));

      envelopeUpdateFailedRef.current = false;
      envelopeRetryCountRef.current = 0;
      setSaverError('envelope', false);
    } catch (err) {
      console.error(err);

      analytics.captureException(err, {
        source: isEmbedded ? 'embed' : 'editor',
        location: 'autosave_meta',
        envelopeId: envelope.id,
      });

      // Solid Ten Sign: the editor is closed (it sent its last try on the way out). A closed editor
      // must not keep retrying in the background: it would later write this older change over a
      // newer one made elsewhere.
      if (editorUnmountedRef.current) {
        return;
      }

      // Solid Ten Sign: keep the failed change; a newer change made meanwhile wins over it.
      pendingEnvelopeUpdateRef.current = mergeEnvelopeUpdates({ data, meta }, pendingEnvelopeUpdateRef.current);

      const isFirstFailure = !envelopeUpdateFailedRef.current;
      envelopeUpdateFailedRef.current = true;
      setSaverError('envelope', true);

      // Retry after 5, 10, 20, then every 30 seconds. Not from inside this save: the autosave
      // would pick the change up again at once and loop while the server is unreachable.
      clearEnvelopeRetry();
      const wait = Math.min(5_000 * 2 ** envelopeRetryCountRef.current, 30_000);
      envelopeRetryCountRef.current += 1;
      envelopeRetryTimerRef.current = setTimeout(() => {
        envelopeRetryTimerRef.current = null;

        if (pendingEnvelopeUpdateRef.current) {
          queueEnvelopeUpdate(null);
        }
      }, wait);

      if (isFirstFailure) {
        toast({
          title: t`Save failed`,
          description: t`We could not save your last change. We will keep trying. Do not send the document until "Sync failed" is gone.`,
          variant: 'destructive',
          duration: 7500,
        });
      }
    } finally {
      envelopeSaveInFlightRef.current = false;
    }
  }, 1000);

  /**
   * Queue a change (or, with null, the change already waiting) for the debounced save.
   * The merged change is read when the save is sent.
   */
  const queueEnvelopeUpdate = (envelopeUpdates: UpdateEnvelopePayload | null) => {
    clearEnvelopeRetry();
    pendingEnvelopeUpdateRef.current = mergeEnvelopeUpdates(pendingEnvelopeUpdateRef.current, envelopeUpdates);

    updateEnvelopeDebounced(() => {
      const merged = pendingEnvelopeUpdateRef.current;
      pendingEnvelopeUpdateRef.current = null;

      return merged ?? {};
    });
  };

  /**
   * Save now and wait. Throws when the change could not be stored, so the caller (the settings
   * dialog) shows an error instead of "Envelope updated". The change stays queued and is retried.
   */
  const updateEnvelopeAsync = async (envelopeUpdates: UpdateEnvelopePayload) => {
    queueEnvelopeUpdate(envelopeUpdates);
    await flushUpdateEnvelope();

    if (envelopeUpdateFailedRef.current) {
      throw new Error(ENVELOPE_UPDATE_NOT_SAVED_YET);
    }
  };

  // Solid Ten Sign: ask before the tab closes while a failed change is still unsaved.
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (envelopeUpdateFailedRef.current && pendingEnvelopeUpdateRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };

    // React may mount, unmount and mount again (development); the editor is open again here.
    editorUnmountedRef.current = false;

    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      clearEnvelopeRetry();
      editorUnmountedRef.current = true;

      // Solid Ten Sign: the editor is closing (e.g. a link inside the app) with a change still
      // waiting for its retry. Send it once more; nobody is left to show the result.
      const pending = pendingEnvelopeUpdateRef.current;

      if (pending && !isEmbedded && (pending.data || pending.meta)) {
        pendingEnvelopeUpdateRef.current = null;

        void updateEnvelopeMutation
          .mutateAsync({ envelopeId: getEnvelope().id, data: pending.data, meta: pending.meta })
          .catch((err) => console.error(err));
      }
    };
  }, []);

  /**
   * Updates the local envelope and debounces the update to the server.
   *
   * Use this when you want to update the local envelope immediately while debouncing
   * the actual update to the server.
   */
  const updateEnvelope = (envelopeUpdates: UpdateEnvelopePayload) => {
    setEnvelope((prev) => ({
      ...prev,
      ...envelopeUpdates.data,
      meta: {
        ...prev.documentMeta,
        ...envelopeUpdates.meta,
      },
    }));

    queueEnvelopeUpdate(envelopeUpdates);
  };

  const getRecipientColorKey = useCallback(
    (recipientId: number) => getRecipientColor(envelope.recipients.findIndex((r) => r.id === recipientId)),
    [envelope.recipients],
  );

  const { refetch: reloadEnvelope } = trpc.envelope.editor.get.useQuery(
    {
      envelopeId: envelope.id,
    },
    {
      enabled: !isEmbedded,
      gcTime: 0,
      ...DO_NOT_INVALIDATE_QUERY_ON_MUTATION,
    },
  );

  /**
   * Fetch and sync the envelope back into the editor.
   *
   * Overrides everything.
   */
  // Solid Ten Sign: only a title or settings change is kept and retried, so only that counts as
  // "not saved yet". A failed recipient, field or content save is not retried: the resync replaces
  // it with the stored copy (and clears its flag), so the screen shows what is really stored.
  const hasUnsavedChanges = () =>
    saverErrorsRef.current.envelope || pendingEnvelopeUpdateRef.current !== null || envelopeSaveInFlightRef.current;

  const hasFailedChanges = () => saverErrorsRef.current.envelope;

  const syncEnvelope = async () => {
    await flushAutosave();

    // Bypass syncing for embedded mode.
    if (isEmbedded) {
      return;
    }

    const fetchedEnvelopeData = await reloadEnvelope();

    // Solid Ten Sign: a failed reload keeps the last data in the query. Applying it would put an old
    // copy on screen; keep the editor as it is and let the caller say the server is not reachable.
    if (fetchedEnvelopeData.isError) {
      throw new Error(ENVELOPE_RELOAD_FAILED);
    }

    if (fetchedEnvelopeData.data) {
      // Solid Ten Sign: a change still waiting for its retry stays on screen; the stored copy
      // must not hide it (the user would think it was undone, and send with the old values).
      const pending = pendingEnvelopeUpdateRef.current;
      const nextEnvelope = pending
        ? applyEnvelopeUpdateLocally(fetchedEnvelopeData.data, pending)
        : fetchedEnvelopeData.data;

      setEnvelope(nextEnvelope);

      editorRecipients.resetForm({
        recipients: nextEnvelope.recipients,
        documentMeta: nextEnvelope.documentMeta,
      });

      editorFields.resetForm(nextEnvelope.fields);
      editorContents.resetForm(nextEnvelope.contents);

      // The recipient, field and content forms now show the stored copy, so their failed saves are over.
      // Say so: a correction (e.g. a signer's email address) that could not be saved is now undone.
      const undone = (['recipients', 'fields', 'contents'] as const).filter((saver) => saverErrorsRef.current[saver]);

      setSaverError('recipients', false);
      setSaverError('fields', false);
      setSaverError('contents', false);

      if (undone.length > 0) {
        toast({
          title: t`A change was not saved`,
          description: t`A change to the recipients or fields could not be saved and was undone. Check the recipients and fields before you send.`,
          variant: 'destructive',
          duration: 15000,
        });
      }
    }
  };

  const setLocalEnvelope = (localEnvelope: Partial<TEditorEnvelope>) => {
    setEnvelope((prev) => ({ ...prev, ...localEnvelope }));
  };

  const isAutosaving = useMemo(() => {
    return (
      isFieldsMutationPending || isContentsMutationPending || isRecipientsMutationPending || isEnvelopeMutationPending
    );
  }, [isFieldsMutationPending, isContentsMutationPending, isRecipientsMutationPending, isEnvelopeMutationPending]);

  const relativePath = useMemo(() => {
    let documentRootPath = formatDocumentsPath(envelope.team.url);
    let templateRootPath = formatTemplatesPath(envelope.team.url);

    const basePath = envelope.type === EnvelopeType.DOCUMENT ? documentRootPath : templateRootPath;
    let envelopePath = `${basePath}/${envelope.id}`;
    let editorPath = `${basePath}/${envelope.id}/edit`;

    if (editorConfig.embedded) {
      let embeddedEditorPath =
        editorConfig.embedded.mode === 'edit'
          ? `/embed/v2/authoring/envelope/edit/${envelope.id}`
          : `/embed/v2/authoring/envelope/create`;

      embeddedEditorPath += `?token=${editorConfig.embedded.presignToken}`;

      envelopePath = embeddedEditorPath;
      editorPath = embeddedEditorPath;
      documentRootPath = embeddedEditorPath;
      templateRootPath = embeddedEditorPath;
    }

    return {
      basePath,
      envelopePath,
      editorPath,
      documentRootPath,
      templateRootPath,
    };
  }, [envelope.type, envelope.id]);

  const navigateToStep = (step: EnvelopeEditorStep) => {
    setSearchParams((prev) => {
      const newParams = new URLSearchParams(prev);

      if (step === 'upload') {
        newParams.delete('step');
      } else {
        newParams.set('step', step);
      }

      return newParams;
    });
  };

  const resetForms = () => {
    const currentEnvelope = getEnvelope();

    editorRecipients.resetForm({
      recipients: currentEnvelope.recipients,
      documentMeta: currentEnvelope.documentMeta,
    });

    editorFields.resetForm(currentEnvelope.fields);
    editorContents.resetForm(currentEnvelope.contents);
  };

  const flushAutosave = async (): Promise<TEditorEnvelope> => {
    // Solid Ten Sign: a failed change waiting for its retry is sent now, not left behind.
    if (pendingEnvelopeUpdateRef.current) {
      queueEnvelopeUpdate(null);
    }

    await Promise.all([flushSetFields(), flushSetContents(), flushSetRecipients(), flushUpdateEnvelope()]);

    // Flush all registered external flushes (e.g., upload page's debounced item updates).
    const externalFlushes = Array.from(externalFlushCallbacksRef.current.values());
    await Promise.all(externalFlushes.map(async (flush) => flush()));

    // Await all registered pending mutations (e.g., in-flight creates/deletes).
    // Use allSettled so a single failed mutation doesn't prevent awaiting the rest.
    if (pendingMutationsRef.current.size > 0) {
      await Promise.allSettled(Array.from(pendingMutationsRef.current));
    }

    return getEnvelope();
  };

  return (
    <EnvelopeEditorContext.Provider
      value={{
        editorConfig,
        envelope,
        isEmbedded,
        isDocument: envelope.type === EnvelopeType.DOCUMENT,
        isTemplate: envelope.type === EnvelopeType.TEMPLATE,
        isCscMode,
        setLocalEnvelope,
        getRecipientColorKey,
        updateEnvelope,
        updateEnvelopeAsync,
        setRecipientsDebounced,
        setRecipientsAsync,
        editorFields,
        editorContents,
        editorRecipients,
        selectedEditorTab,
        setSelectedEditorTab,
        isPlacingItem,
        setIsPlacingItem,
        autosaveError,
        hasUnsavedChanges,
        hasFailedChanges,
        envelopeSaveFailed: saverErrors.envelope,
        flushAutosave,
        isAutosaving,
        relativePath,
        syncEnvelope,
        navigateToStep,
        resetForms,
        registerExternalFlush,
        registerPendingMutation,
        organisationEmails,
      }}
    >
      {children}
    </EnvelopeEditorContext.Provider>
  );
};

type MapLocalRecipientsToRecipientsOptions = {
  envelope: TEditorEnvelope;
  localRecipients: TSetEnvelopeRecipientsRequest['recipients'];
};

const mapLocalRecipientsToRecipients = ({
  envelope,
  localRecipients,
}: MapLocalRecipientsToRecipientsOptions): TEditorEnvelope['recipients'] => {
  let smallestRecipientId = localRecipients.reduce((min, recipient) => {
    if (recipient.id && recipient.id < min) {
      return recipient.id;
    }

    return min;
  }, -1);

  return localRecipients.map((recipient) => {
    const foundRecipient = envelope.recipients.find((r) => r.id === recipient.id);

    let recipientId = recipient.id;

    if (recipientId === undefined) {
      recipientId = smallestRecipientId;
      smallestRecipientId--;
    }

    return {
      id: recipientId,
      envelopeId: envelope.id,
      email: recipient.email,
      name: recipient.name,
      token: foundRecipient?.token || '',
      documentDeletedAt: foundRecipient?.documentDeletedAt || null,
      expired: foundRecipient?.expired || null,
      signedAt: foundRecipient?.signedAt || null,
      authOptions: recipient.actionAuth.length > 0 ? { actionAuth: recipient.actionAuth, accessAuth: [] } : null,
      signingOrder: recipient.signingOrder ?? null,
      rejectionReason: foundRecipient?.rejectionReason || null,
      role: recipient.role,
      readStatus: foundRecipient?.readStatus || ReadStatus.NOT_OPENED,
      signingStatus: foundRecipient?.signingStatus || SigningStatus.NOT_SIGNED,
      sendStatus: foundRecipient?.sendStatus || SendStatus.NOT_SENT,
      expiresAt: foundRecipient?.expiresAt || null,
      expirationNotifiedAt: foundRecipient?.expirationNotifiedAt || null,
    };
  });
};

type TEditorEnvelopeContentWithFormId = TEditorEnvelope['contents'][number] & {
  formId?: string;
};

type MapLocalContentsToContentsOptions = {
  localContents: TLocalContent[];
  envelope: TEditorEnvelope;
};

const mapLocalContentsToContents = ({
  envelope,
  localContents,
}: MapLocalContentsToContentsOptions): TEditorEnvelopeContentWithFormId[] => {
  return localContents.map((content) => {
    return {
      id: content.id ?? `${PRESIGNED_ENVELOPE_CONTENT_ID_PREFIX}${content.formId}`,
      formId: content.formId,
      envelopeId: envelope.id,
      envelopeItemId: content.envelopeItemId,
      contentMeta: content.contentMeta,
      dataContentId: content.dataContentId,
      data: content.data,
    };
  });
};

type MapLocalFieldsToFieldsOptions = {
  localFields: TLocalField[];
  envelope: TEditorEnvelope;
};

const mapLocalFieldsToFields = ({
  envelope,
  localFields,
}: MapLocalFieldsToFieldsOptions): TSetEnvelopeFieldsResponse['data'] => {
  let smallestFieldId = localFields.reduce((min, field) => {
    if (field.id && field.id < min) {
      return field.id;
    }

    return min;
  }, -1);

  return localFields.map((field) => {
    const foundField = envelope.fields.find((envelopeField) => envelopeField.id === field.id);

    let fieldId = field.id;

    if (fieldId === undefined) {
      fieldId = smallestFieldId;
      smallestFieldId--;
    }

    return {
      ...field,
      formId: field.formId,
      id: fieldId,
      envelopeId: envelope.id,
      envelopeItemId: field.envelopeItemId,
      type: field.type,
      recipientId: field.recipientId,
      positionX: new Prisma.Decimal(field.positionX),
      positionY: new Prisma.Decimal(field.positionY),
      width: new Prisma.Decimal(field.width),
      height: new Prisma.Decimal(field.height),
      secondaryId: foundField?.secondaryId || '',
      inserted: foundField?.inserted || false,
      customText: foundField?.customText || '',
      fieldMeta: field.fieldMeta || null,
    };
  });
};
