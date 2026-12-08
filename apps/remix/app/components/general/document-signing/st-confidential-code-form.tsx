import { Alert, AlertDescription } from '@documenso/ui/primitives/alert';
import { Button } from '@documenso/ui/primitives/button';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@documenso/ui/primitives/form/form';
import { Input } from '@documenso/ui/primitives/input';
import { zodResolver } from '@hookform/resolvers/zod';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router';
import { z } from 'zod';

const ZConfidentialCodeFormSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, { message: 'Enter the 6-digit code.' }),
});

type TConfidentialCodeFormSchema = z.infer<typeof ZConfidentialCodeFormSchema>;

type SendResponse = { status: 'SENT' } | { status: 'COOLDOWN'; retryAfterSeconds: number };
type VerifyResponse = { status: 'GRANTED' } | { status: 'WRONG'; attemptsLeft: number } | { status: 'NEW_CODE_NEEDED' };

type Notice =
  | { kind: 'sent' }
  | { kind: 'cooldown'; seconds: number }
  | { kind: 'wrong'; attemptsLeft: number }
  | { kind: 'new-code-needed' }
  | { kind: 'busy' }
  | { kind: 'error' };

export type ConfidentialCodeFormProps = {
  token: string;
  maskedEmail: string;
  hasActiveCode: boolean;
};

/**
 * Solid Ten Sign: asks for the emailed code that opens a confidential document's signed copy. The
 * first visit sends a code; a reload while a code is still valid sends nothing new.
 */
export const ConfidentialCodeForm = ({ token, maskedEmail, hasActiveCode }: ConfidentialCodeFormProps) => {
  const { _ } = useLingui();
  const navigate = useNavigate();

  const [notice, setNotice] = useState<Notice | null>(hasActiveCode ? { kind: 'sent' } : null);
  const [isSending, setIsSending] = useState(false);
  const hasAutoSent = useRef(false);

  const form = useForm<TConfidentialCodeFormSchema>({
    resolver: zodResolver(ZConfidentialCodeFormSchema),
    defaultValues: { code: '' },
  });

  const basePath = `/api/files/confidential-access/${encodeURIComponent(token)}`;

  const sendCode = async () => {
    setIsSending(true);

    try {
      const response = await fetch(`${basePath}/send`, { method: 'POST' });

      if (response.status === 429) {
        setNotice({ kind: 'busy' });
        return;
      }

      if (!response.ok) {
        setNotice({ kind: 'error' });
        return;
      }

      const result: SendResponse = await response.json();

      setNotice(result.status === 'SENT' ? { kind: 'sent' } : { kind: 'cooldown', seconds: result.retryAfterSeconds });
    } catch {
      setNotice({ kind: 'error' });
    } finally {
      setIsSending(false);
    }
  };

  useEffect(() => {
    if (hasActiveCode || hasAutoSent.current) {
      return;
    }

    hasAutoSent.current = true;
    void sendCode();
  }, [hasActiveCode]);

  const onSubmit = async ({ code }: TConfidentialCodeFormSchema) => {
    try {
      const response = await fetch(`${basePath}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });

      if (response.status === 429) {
        setNotice({ kind: 'busy' });
        return;
      }

      if (!response.ok) {
        setNotice({ kind: 'error' });
        return;
      }

      const result: VerifyResponse = await response.json();

      if (result.status === 'GRANTED') {
        await navigate(`/sign/${encodeURIComponent(token)}/complete`);
        return;
      }

      form.reset({ code: '' });

      setNotice(
        result.status === 'WRONG' ? { kind: 'wrong', attemptsLeft: result.attemptsLeft } : { kind: 'new-code-needed' },
      );
    } catch {
      setNotice({ kind: 'error' });
    }
  };

  return (
    <div className="flex w-full flex-col items-center">
      <p>
        <Trans>We emailed a 6-digit code to {maskedEmail}. Enter it below to open the document.</Trans>
      </p>

      {notice && (
        <Alert
          variant={notice.kind === 'sent' ? 'neutral' : 'warning'}
          className="mt-4 w-full max-w-sm text-left"
          data-testid="confidential-code-notice"
        >
          <AlertDescription>
            {notice.kind === 'sent' && <Trans>The code works once, for 10 minutes.</Trans>}
            {notice.kind === 'cooldown' && (
              <Trans>We sent a code a moment ago. You can ask for a new one in {notice.seconds} seconds.</Trans>
            )}
            {notice.kind === 'wrong' && (
              <Trans>That code is not right. You have {notice.attemptsLeft} tries left with this code.</Trans>
            )}
            {notice.kind === 'new-code-needed' && (
              <Trans>This code no longer works. Send a new code and try again.</Trans>
            )}
            {notice.kind === 'busy' && <Trans>Too many tries. Wait a little, then try again.</Trans>}
            {notice.kind === 'error' && <Trans>Something went wrong. Try again in a moment.</Trans>}
          </AlertDescription>
        </Alert>
      )}

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="mt-6 w-full max-w-sm">
          <fieldset className="flex flex-col gap-4" disabled={form.formState.isSubmitting}>
            <FormField
              control={form.control}
              name="code"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    <Trans>Code</Trans>
                  </FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      className="text-center text-lg tracking-widest"
                      aria-label={_(msg`Code`)}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Button type="submit" loading={form.formState.isSubmitting}>
              <Trans>Open the document</Trans>
            </Button>

            <Button type="button" variant="ghost" onClick={() => void sendCode()} loading={isSending}>
              <Trans>Send a new code</Trans>
            </Button>
          </fieldset>
        </form>
      </Form>
    </div>
  );
};
