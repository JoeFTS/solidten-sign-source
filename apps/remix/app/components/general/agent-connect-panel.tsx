import {
  AGENT_CLIENT_GROUPS,
  type AgentClientGroup,
  formatAgentMcpUrl,
  getAgentClientRecipes,
} from '@documenso/lib/constants/agent-clients';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { trpc } from '@documenso/trpc/react';
import { CopyTextButton } from '@documenso/ui/components/common/copy-text-button';
import { Alert, AlertDescription } from '@documenso/ui/primitives/alert';
import { Button } from '@documenso/ui/primitives/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@documenso/ui/primitives/dialog';
import { Label } from '@documenso/ui/primitives/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@documenso/ui/primitives/select';
import { useToast } from '@documenso/ui/primitives/use-toast';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useMemo, useState } from 'react';

/**
 * Solid Ten Sign: "Connect" for an agent. The person picks the program; the panel shows the
 * steps and the text to paste for that program. With a token (right after an agent is added)
 * the text is complete; without one it holds a placeholder.
 *
 * The recipes (steps, snippets, notes) name the menus of other products, so they are English
 * only: see `agent-clients.ts`.
 */
export const AgentConnectPanel = ({ token }: { token?: string }) => {
  const { _ } = useLingui();
  const { toast } = useToast();

  // Whether this server offers the browser sign-in decides what a sign-in-only product is told.
  const { data: signInInfo } = trpc.agentOAuth.getInfo.useQuery();
  const signIn = signInInfo?.enabled ?? false;

  const recipes = useMemo(
    () => getAgentClientRecipes({ url: formatAgentMcpUrl(NEXT_PUBLIC_WEBAPP_URL()), token, signIn }),
    [token, signIn],
  );

  const [clientId, setClientId] = useState(recipes[0].id);

  const recipe = recipes.find((item) => item.id === clientId) ?? recipes[0];
  const groups = Object.keys(AGENT_CLIENT_GROUPS) as AgentClientGroup[];

  return (
    <div className="min-w-0 space-y-4" data-testid="agent-connect-panel">
      <div className="space-y-2">
        <Label htmlFor="agent-connect-client">
          <Trans>Which program do you connect?</Trans>
        </Label>

        <Select value={clientId} onValueChange={setClientId}>
          <SelectTrigger id="agent-connect-client" className="bg-background" data-testid="agent-connect-client">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="max-h-80">
            {groups.map((group) => (
              <SelectGroup key={group}>
                <SelectLabel>{AGENT_CLIENT_GROUPS[group]}</SelectLabel>
                {recipes
                  .filter((item) => item.group === group)
                  .map((item) => (
                    <SelectItem key={item.id} value={item.id} data-testid={`agent-connect-option-${item.id}`}>
                      {item.name}
                    </SelectItem>
                  ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>

      {recipe.needsBrowserSignIn ? (
        <Alert variant="warning" data-testid="agent-connect-blocked">
          <AlertDescription>{recipe.note}</AlertDescription>
        </Alert>
      ) : (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-foreground text-sm" data-testid="agent-connect-steps">
            {recipe.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>

          {recipe.snippets.map((snippet, index) => (
            <div key={`${recipe.id}-${index}`} className="min-w-0 space-y-1">
              <p className="font-medium text-muted-foreground text-xs">{snippet.label}</p>

              <div className="relative min-w-0 rounded-md border bg-muted/40">
                <pre
                  className="max-h-56 max-w-full overflow-auto whitespace-pre p-3 pr-12 font-mono text-foreground text-xs"
                  data-testid={`agent-connect-snippet-${index}`}
                >
                  {snippet.code}
                </pre>
                <div className="absolute top-1.5 right-1.5">
                  <CopyTextButton
                    value={snippet.code}
                    onCopySuccess={() => toast({ title: _(msg`Copied to clipboard`) })}
                  />
                </div>
              </div>
            </div>
          ))}

          {recipe.note && <p className="text-muted-foreground text-sm">{recipe.note}</p>}

          {recipe.checked === 'unverified' && (
            <p className="text-muted-foreground text-xs" data-testid="agent-connect-unverified">
              <Trans>
                We have not confirmed these steps with this product. If they do not match what you see, use "Another
                program".
              </Trans>
            </p>
          )}
        </>
      )}

      {!token && !recipe.needsBrowserSignIn && !recipe.usesBrowserSignIn && (
        <p className="text-muted-foreground text-xs">
          <Trans>
            Replace agt_YOUR_TOKEN with the token of your agent. A token is shown once, when you add the agent.
          </Trans>
        </p>
      )}
    </div>
  );
};

/** The same panel behind a button, for a person who already has a token. */
export const AgentConnectDialog = () => {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="flex-shrink-0" data-testid="agent-connect-button">
          <Trans>How to connect</Trans>
        </Button>
      </DialogTrigger>

      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" position="center">
        <DialogHeader>
          <DialogTitle>
            <Trans>Connect an agent</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>Pick the program. Then follow the steps and paste the text.</Trans>
          </DialogDescription>
        </DialogHeader>

        <AgentConnectPanel />
      </DialogContent>
    </Dialog>
  );
};
