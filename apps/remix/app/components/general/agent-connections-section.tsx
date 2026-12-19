import { trpc } from '@documenso/trpc/react';
import { Alert, AlertDescription, AlertTitle } from '@documenso/ui/primitives/alert';
import { Badge } from '@documenso/ui/primitives/badge';
import { Button } from '@documenso/ui/primitives/button';
import { useToast } from '@documenso/ui/primitives/use-toast';
import { Trans, useLingui } from '@lingui/react/macro';

import { AGENT_SCOPE_LABELS } from '~/components/dialogs/agent-token-dialogs';

/**
 * Solid Ten Sign: "Connected assistants" in a person's security settings.
 *
 * The assistants this person connected with the browser sign-in, in every team, each with a
 * Disconnect button. A member needs no team right to end their own connection. Shown only
 * when the person has a connection, so nothing appears on a server without the sign-in.
 */
export const AgentConnectionsSection = () => {
  const { t, i18n } = useLingui();
  const { toast } = useToast();
  const utils = trpc.useUtils();

  const { data: connections } = trpc.agentOAuth.getMine.useQuery();

  const { mutateAsync: revoke, isPending } = trpc.agentOAuth.revokeMine.useMutation({
    onSuccess: async () => {
      await utils.agentOAuth.getMine.invalidate();
      toast({ title: t`The assistant is disconnected`, duration: 5000 });
    },
    onError: () => toast({ title: t`Something went wrong. Try again.`, variant: 'destructive', duration: 5000 }),
  });

  if (!connections || connections.length === 0) {
    return null;
  }

  return (
    <Alert className="mt-6 p-6" variant="neutral" data-testid="agent-connections-section">
      <AlertTitle>
        <Trans>Connected assistants</Trans>
      </AlertTitle>

      <AlertDescription>
        <Trans>
          Assistants you connected to Solid Ten Sign. Each one prepares documents as you in one team. It cannot send or
          sign.
        </Trans>
      </AlertDescription>

      <ul className="mt-4 space-y-3">
        {connections.map((connection) => (
          <li
            key={connection.id}
            className="flex flex-col justify-between gap-3 rounded-md border bg-background p-3 sm:flex-row sm:items-center"
            data-testid="agent-connection-row"
          >
            <div className="min-w-0">
              <p className="font-medium text-foreground text-sm">{connection.name}</p>
              <p className="text-muted-foreground text-xs">
                <Trans>
                  Team {connection.teamName}. Connected {i18n.date(connection.createdAt)}.
                </Trans>{' '}
                {connection.lastUsedAt ? (
                  <Trans>Last used {i18n.date(connection.lastUsedAt)}.</Trans>
                ) : (
                  <Trans>Not used yet.</Trans>
                )}
              </p>
              <div className="mt-1 flex flex-wrap gap-1">
                {connection.scopes.map((scope) => (
                  <Badge key={scope} variant="neutral" size="small">
                    {i18n._(AGENT_SCOPE_LABELS[scope].label)}
                  </Badge>
                ))}
              </div>
            </div>

            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="flex-shrink-0"
              disabled={isPending}
              onClick={() => void revoke({ agentTokenId: connection.id })}
              data-testid="agent-connection-revoke"
            >
              <Trans>Disconnect</Trans>
            </Button>
          </li>
        ))}
      </ul>
    </Alert>
  );
};
