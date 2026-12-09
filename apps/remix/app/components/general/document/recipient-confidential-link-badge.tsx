import { AppError } from '@documenso/lib/errors/app-error';
import { trpc as trpcReact } from '@documenso/trpc/react';
import { Badge } from '@documenso/ui/primitives/badge';
import { Button } from '@documenso/ui/primitives/button';
import { PopoverHover } from '@documenso/ui/primitives/popover';
import { useToast } from '@documenso/ui/primitives/use-toast';
import { Trans, useLingui } from '@lingui/react/macro';
import { LockKeyholeIcon } from 'lucide-react';
import { useRef } from 'react';

export type RecipientConfidentialLinkBadgeProps = {
  envelopeId: string;
  recipientId: number;
};

/**
 * Solid Ten Sign: a completed confidential document. The recipient opens the signed copy with an
 * emailed code, and the link ends some days after the last signed-copy email. "Resend signed copy"
 * sends a new email, which also starts the link's days again.
 */
export const RecipientConfidentialLinkBadge = ({ envelopeId, recipientId }: RecipientConfidentialLinkBadgeProps) => {
  const { t, i18n } = useLingui();
  const { toast } = useToast();

  const utils = trpcReact.useUtils();

  const { data: linkStatus } = trpcReact.lifecycle.getConfidentialLinkStatus.useQuery({ envelopeId, recipientId });
  const isExpired = linkStatus?.isExpired === true;
  // A request is moot once the link works again (the owner resent the copy themselves).
  const hasOpenRequest = isExpired && linkStatus?.hasOpenRequest === true;
  const linkEndsAt = linkStatus?.expiresAt
    ? i18n.date(linkStatus.expiresAt, { dateStyle: 'medium', timeStyle: 'short' })
    : null;

  const {
    mutateAsync: resendSignedCopy,
    isPending,
    isSuccess,
  } = trpcReact.lifecycle.resendSignedCopy.useMutation({
    // The new days start when the email job has sent the copy, a moment after this answer.
    onSuccess: () => {
      setTimeout(() => {
        void utils.lifecycle.getConfidentialLinkStatus.invalidate({ envelopeId, recipientId });
      }, 10_000);
    },
  });

  const isSendingRef = useRef(false);

  const onResend = async () => {
    if (isSendingRef.current) {
      return;
    }

    isSendingRef.current = true;

    try {
      await resendSignedCopy({ envelopeId, recipientId });

      toast({
        title: t`Signed copy on its way`,
        description: t`The recipient gets the link again, and its days start again.`,
        duration: 5000,
      });
    } catch (err) {
      const error = AppError.parseError(err);

      toast({
        title: t`Could not send`,
        description: error.userMessage ?? t`The email could not be sent. Try again later.`,
        variant: 'destructive',
      });

      isSendingRef.current = false;
    }
  };

  return (
    <PopoverHover
      trigger={
        <Badge
          variant={isExpired || hasOpenRequest ? 'warning' : 'neutral'}
          data-testid={`recipient-confidential-link-${recipientId}`}
          data-expired={isExpired ? 'true' : 'false'}
          data-requested={hasOpenRequest ? 'true' : 'false'}
        >
          <LockKeyholeIcon className="mr-1 h-3 w-3" />
          {hasOpenRequest ? (
            <Trans>New link requested</Trans>
          ) : isExpired ? (
            <Trans>Link expired: resend</Trans>
          ) : (
            <Trans>Confidential link</Trans>
          )}
        </Badge>
      }
    >
      <p className="text-muted-foreground text-sm">
        {hasOpenRequest ? (
          <Trans>
            This recipient's link has expired and they asked for a new one. We emailed you a button to approve it, or
            resend the signed copy here.
          </Trans>
        ) : isExpired ? (
          <Trans>
            This recipient's link has expired, so they can no longer open the signed copy. Resend the signed copy to
            give them a working link.
          </Trans>
        ) : (
          <Trans>
            This recipient opens the signed copy with a code we email them. The link stops working some days after the
            last signed-copy email.
          </Trans>
        )}
      </p>

      {!isExpired && linkEndsAt && (
        <p className="mt-1 text-muted-foreground text-xs">
          <Trans>The link works until {linkEndsAt}.</Trans>
        </p>
      )}

      <p className="mt-1 text-muted-foreground text-xs">
        <Trans>Resending the signed copy emails the link again and starts its days again.</Trans>
      </p>

      <Button
        className="mt-2"
        size="sm"
        type="button"
        loading={isPending}
        disabled={isPending || isSuccess}
        onClick={onResend}
        data-testid={`recipient-confidential-resend-${recipientId}`}
      >
        <Trans>Resend signed copy</Trans>
      </Button>
    </PopoverHover>
  );
};
