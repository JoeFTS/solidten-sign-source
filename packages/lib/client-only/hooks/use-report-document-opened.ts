import { trpc } from '@documenso/trpc/react';
import { useEffect } from 'react';

import {
  isHumanOpenSignal,
  isRetryableOpenReportError,
  OPENED_REPORT_RETRY_DELAYS_MS,
  OPENED_SIGNAL_EVENTS,
} from '../../utils/opened-by-signer';
import { useLatestRef } from './use-latest-ref';

const wait = async (ms: number) => await new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Solid Ten Sign (NEXT_PRIVATE_ST_OPENED_BY_SIGNER): reports "opened" once, after the first
 * trusted input on a visible page. Time on the page alone never counts.
 *
 * `isEnabled` comes from the loader: false when the switch is off (the load already recorded it)
 * or the recipient is already opened. The server decides whether the call records anything.
 */
export const useReportDocumentOpened = ({ token, isEnabled }: { token: string | null; isEnabled: boolean }) => {
  const { mutateAsync } = trpc.recipient.markDocumentOpenedWithToken.useMutation();

  // A ref, so a new mutate function on re-render never re-arms the listeners after a report.
  const markDocumentOpenedRef = useLatestRef(mutateAsync);

  useEffect(() => {
    if (!isEnabled || !token) {
      return;
    }

    const listeners = new AbortController();
    let isCancelled = false;

    const report = async () => {
      for (let attempt = 0; attempt <= OPENED_REPORT_RETRY_DELAYS_MS.length; attempt++) {
        try {
          await markDocumentOpenedRef.current({ token });

          return;
        } catch (err) {
          const delay = OPENED_REPORT_RETRY_DELAYS_MS[attempt];

          if (isCancelled || delay === undefined || !isRetryableOpenReportError(err)) {
            return;
          }

          await wait(delay);
        }
      }
    };

    const onSignal = (event: Event) => {
      const movement = event instanceof PointerEvent ? event : undefined;

      const isHuman = isHumanOpenSignal(
        {
          type: event.type,
          isTrusted: event.isTrusted,
          movementX: movement?.movementX,
          movementY: movement?.movementY,
        },
        document.visibilityState,
      );

      if (!isHuman || listeners.signal.aborted) {
        return;
      }

      listeners.abort();
      void report();
    };

    for (const type of OPENED_SIGNAL_EVENTS) {
      window.addEventListener(type, onSignal, { capture: true, passive: true, signal: listeners.signal });
    }

    return () => {
      isCancelled = true;
      listeners.abort();
    };
  }, [token, isEnabled, markDocumentOpenedRef]);
};
