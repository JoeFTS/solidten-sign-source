import { authClient } from '@documenso/auth/client';
import { useSession } from '@documenso/lib/client-only/providers/session';
import { AGENT_SCOPES, type AgentScope, DEFAULT_AGENT_SCOPES } from '@documenso/lib/constants/agent-token';
import { formatPath } from '@documenso/lib/constants/app';
import { SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN_CODE } from '@documenso/lib/constants/credential-step-up';
import { getApiTokenStepUpMessage } from '@documenso/lib/constants/credential-step-up-messages';
import { AppError } from '@documenso/lib/errors/app-error';
import { trpc } from '@documenso/trpc/react';
import type { TGetAgentTokensResponse } from '@documenso/trpc/server/agent-token-router/schema';
import { CopyTextButton } from '@documenso/ui/components/common/copy-text-button';
import { Alert, AlertDescription } from '@documenso/ui/primitives/alert';
import { Button } from '@documenso/ui/primitives/button';
import { Checkbox } from '@documenso/ui/primitives/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@documenso/ui/primitives/dialog';
import { Input } from '@documenso/ui/primitives/input';
import { Label } from '@documenso/ui/primitives/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@documenso/ui/primitives/select';
import { useToast } from '@documenso/ui/primitives/use-toast';
import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useEffect, useState } from 'react';

import { AgentConnectPanel } from '~/components/general/agent-connect-panel';
import { useCurrentTeam } from '~/providers/team';

/**
 * Solid Ten Sign: the dialogs of Team Settings, Agents.
 * An agent prepares drafts. It can never send a document or sign one; no permission adds that.
 */
export const AGENT_SCOPE_LABELS: Record<AgentScope, { label: MessageDescriptor; description: MessageDescriptor }> = {
  read: {
    label: msg`Read`,
    description: msg`List templates and documents, see status and audit trail, download signed documents.`,
  },
  draft: {
    label: msg`Prepare drafts`,
    description: msg`Create drafts, set recipients and fields, and ask you to review. A person sends.`,
  },
  remind: {
    label: msg`Send reminders`,
    description: msg`Send the signing email again for a document a person already sent.`,
  },
  cancel: {
    label: msg`Cancel documents`,
    description: msg`Cancel a document that is out for signature. This cannot be undone.`,
  },
};

const NEVER = 'NEVER';

const EXPIRY_OPTIONS: Record<string, MessageDescriptor> = {
  ONE_WEEK: msg`7 days`,
  ONE_MONTH: msg`1 month`,
  THREE_MONTHS: msg`3 months`,
  SIX_MONTHS: msg`6 months`,
  ONE_YEAR: msg`12 months`,
  [NEVER]: msg`Never`,
};

type Expiry = 'ONE_WEEK' | 'ONE_MONTH' | 'THREE_MONTHS' | 'SIX_MONTHS' | 'ONE_YEAR';

const ScopeCheckboxes = ({ value, onChange }: { value: AgentScope[]; onChange: (next: AgentScope[]) => void }) => {
  const { _ } = useLingui();

  return (
    <div className="space-y-3">
      {AGENT_SCOPES.map((scope) => (
        <div key={scope} className="flex items-start gap-3">
          <Checkbox
            id={`agent-scope-${scope}`}
            data-testid={`agent-scope-${scope}`}
            className="mt-0.5"
            checked={value.includes(scope)}
            onCheckedChange={(checked) =>
              onChange(
                checked
                  ? AGENT_SCOPES.filter((s) => s === scope || value.includes(s))
                  : value.filter((s) => s !== scope),
              )
            }
          />
          <Label htmlFor={`agent-scope-${scope}`} className="font-normal leading-snug">
            <span className="font-medium text-foreground">{_(AGENT_SCOPE_LABELS[scope].label)}</span>
            <span className="block text-muted-foreground text-sm">{_(AGENT_SCOPE_LABELS[scope].description)}</span>
          </Label>
        </div>
      ))}
    </div>
  );
};

const TwoFactorInput = ({ value, onChange }: { value: string; onChange: (next: string) => void }) => (
  <div className="space-y-2">
    <Label htmlFor="agent-two-factor">
      <Trans>Authenticator or backup code</Trans>
    </Label>
    <Input
      id="agent-two-factor"
      className="bg-background"
      autoComplete="one-time-code"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  </div>
);

const SignInAgainAlert = () => (
  <Alert variant="destructive" data-testid="agent-sign-in-again">
    <AlertDescription>
      <Trans>For your security, sign in again to change an agent. Then make the change within 10 minutes.</Trans>
    </AlertDescription>

    <Button
      type="button"
      variant="secondary"
      className="mt-3"
      onClick={() =>
        void authClient.signOut({
          redirectPath: formatPath(`/signin?returnTo=${encodeURIComponent(window.location.pathname)}`),
        })
      }
    >
      <Trans>Sign out and sign in again</Trans>
    </Button>
  </Alert>
);

/** Runs a credential change and reports the step-up cases the same way in every dialog. */
const useStepUp = () => {
  const { _ } = useLingui();
  const { toast } = useToast();
  const [needsSignIn, setNeedsSignIn] = useState(false);

  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      const error = AppError.parseError(err);

      if (error.code === SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN_CODE) {
        setNeedsSignIn(true);

        return;
      }

      toast({
        title: _(msg`An error occurred`),
        description: _(getApiTokenStepUpMessage(error.code) ?? msg`Something went wrong. Please try again later.`),
        variant: 'destructive',
        duration: 5000,
      });
    }
  };

  return { run, needsSignIn, reset: () => setNeedsSignIn(false) };
};

export const AgentTokenCreateDialog = () => {
  const { _ } = useLingui();
  const { toast } = useToast();
  const team = useCurrentTeam();
  const { user } = useSession();
  const utils = trpc.useUtils();

  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<AgentScope[]>([...DEFAULT_AGENT_SCOPES]);
  const [expiresIn, setExpiresIn] = useState<string>('THREE_MONTHS');
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  const stepUp = useStepUp();
  const { mutateAsync: createAgent, isPending } = trpc.agentToken.create.useMutation();

  useEffect(() => {
    if (open) {
      setName('');
      setScopes([...DEFAULT_AGENT_SCOPES]);
      setExpiresIn('THREE_MONTHS');
      setTwoFactorCode('');
      setCreatedToken(null);
      stepUp.reset();
    }
  }, [open]);

  const onSubmit = async () =>
    await stepUp.run(async () => {
      const { token } = await createAgent({
        teamId: team.id,
        name: name.trim(),
        scopes,
        expiresIn: expiresIn === NEVER ? null : (expiresIn as Expiry),
        twoFactorCode: user.twoFactorEnabled ? twoFactorCode : undefined,
      });

      setCreatedToken(token);
      await utils.agentToken.getMany.invalidate();
    });

  return (
    <Dialog open={open} onOpenChange={(value) => !isPending && setOpen(value)}>
      <DialogTrigger asChild>
        <Button className="flex-shrink-0" data-testid="agent-create-button">
          <Trans>Add agent</Trans>
        </Button>
      </DialogTrigger>

      <DialogContent
        className={createdToken ? 'max-h-[90vh] overflow-y-auto sm:max-w-2xl' : 'max-w-lg'}
        position="center"
        onInteractOutside={(event) => {
          // The token is shown once. A stray click must not lose it.
          if (createdToken) {
            event.preventDefault();
          }
        }}
      >
        {createdToken ? (
          <>
            <DialogHeader>
              <DialogTitle>
                <Trans>Agent added</Trans>
              </DialogTitle>
              <DialogDescription>
                <Trans>Copy the token now. For security reasons you will not be able to see it again.</Trans>
              </DialogDescription>
            </DialogHeader>

            <div className="relative min-w-0">
              <Input
                className="pr-12 font-mono text-sm"
                aria-label={_(msg`Your new agent token`)}
                data-testid="agent-created-token"
                readOnly
                value={createdToken}
              />
              <div className="absolute top-0 right-2 bottom-0 flex items-center justify-center">
                <CopyTextButton
                  value={createdToken}
                  onCopySuccess={() => toast({ title: _(msg`Token copied to clipboard`) })}
                />
              </div>
            </div>

            <div className="min-w-0 border-t pt-4">
              <p className="mb-3 font-medium text-foreground text-sm">
                <Trans>Connect it now</Trans>
              </p>
              <AgentConnectPanel token={createdToken} />
            </div>

            <DialogFooter>
              <Button type="button" onClick={() => setOpen(false)}>
                <Trans>Done</Trans>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                <Trans>Add agent</Trans>
              </DialogTitle>
              <DialogDescription>
                <Trans>
                  An agent prepares documents for you. It cannot send a document for signature and it cannot sign. You
                  review each draft and press Send.
                </Trans>
              </DialogDescription>
            </DialogHeader>

            <fieldset className="flex flex-col space-y-4" disabled={isPending}>
              <div className="space-y-2">
                <Label htmlFor="agent-name">
                  <Trans>Name</Trans>
                </Label>
                <Input
                  id="agent-name"
                  data-testid="agent-name"
                  className="bg-background"
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
                <p className="text-muted-foreground text-sm">
                  <Trans>The audit trail shows this name on everything the agent does.</Trans>
                </p>
              </div>

              <div className="space-y-2">
                <Label>
                  <Trans>Permissions</Trans>
                </Label>
                <ScopeCheckboxes value={scopes} onChange={setScopes} />
              </div>

              <div className="space-y-2">
                <Label>
                  <Trans>Expires in</Trans>
                </Label>
                <Select value={expiresIn} onValueChange={setExpiresIn}>
                  <SelectTrigger className="bg-background">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(EXPIRY_OPTIONS).map(([key, label]) => (
                      <SelectItem key={key} value={key}>
                        {_(label)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {user.twoFactorEnabled && <TwoFactorInput value={twoFactorCode} onChange={setTwoFactorCode} />}

              {stepUp.needsSignIn && <SignInAgainAlert />}

              <DialogFooter>
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                  <Trans>Cancel</Trans>
                </Button>
                <Button
                  type="button"
                  data-testid="agent-create-submit"
                  loading={isPending}
                  disabled={name.trim().length === 0 || scopes.length === 0}
                  onClick={() => void onSubmit()}
                >
                  <Trans>Add agent</Trans>
                </Button>
              </DialogFooter>
            </fieldset>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

type AgentRow = TGetAgentTokensResponse[number];

export const AgentTokenEditDialog = ({ agent }: { agent: AgentRow }) => {
  const { _ } = useLingui();
  const { toast } = useToast();
  const team = useCurrentTeam();
  const { user } = useSession();
  const utils = trpc.useUtils();

  const [open, setOpen] = useState(false);
  const [scopes, setScopes] = useState<AgentScope[]>(agent.scopes);
  const [twoFactorCode, setTwoFactorCode] = useState('');

  const stepUp = useStepUp();
  const { mutateAsync: updateAgent, isPending } = trpc.agentToken.update.useMutation();

  useEffect(() => {
    if (open) {
      setScopes(agent.scopes);
      setTwoFactorCode('');
      stepUp.reset();
    }
  }, [open]);

  const onSubmit = async () =>
    await stepUp.run(async () => {
      await updateAgent({
        teamId: team.id,
        agentTokenId: agent.id,
        scopes,
        twoFactorCode: user.twoFactorEnabled ? twoFactorCode : undefined,
      });

      await utils.agentToken.getMany.invalidate();
      toast({ title: _(msg`Permissions saved`), duration: 5000 });
      setOpen(false);
    });

  return (
    <Dialog open={open} onOpenChange={(value) => !isPending && setOpen(value)}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid={`agent-edit-${agent.id}`}>
          <Trans>Permissions</Trans>
        </Button>
      </DialogTrigger>

      <DialogContent className="max-w-lg" position="center">
        <DialogHeader>
          <DialogTitle>
            <Trans>Permissions of "{agent.name}"</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>A change counts from the agent's next request.</Trans>
          </DialogDescription>
        </DialogHeader>

        <fieldset className="flex flex-col space-y-4" disabled={isPending}>
          <ScopeCheckboxes value={scopes} onChange={setScopes} />

          {user.twoFactorEnabled && <TwoFactorInput value={twoFactorCode} onChange={setTwoFactorCode} />}

          {stepUp.needsSignIn && <SignInAgainAlert />}

          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button
              type="button"
              data-testid="agent-edit-submit"
              loading={isPending}
              disabled={scopes.length === 0}
              onClick={() => void onSubmit()}
            >
              <Trans>Save</Trans>
            </Button>
          </DialogFooter>
        </fieldset>
      </DialogContent>
    </Dialog>
  );
};

export const AgentTokenRevokeDialog = ({ agent }: { agent: AgentRow }) => {
  const { _ } = useLingui();
  const { toast } = useToast();
  const team = useCurrentTeam();
  const utils = trpc.useUtils();

  const [open, setOpen] = useState(false);
  const { mutateAsync: revokeAgent, isPending } = trpc.agentToken.revoke.useMutation();

  const onRevoke = async () => {
    try {
      await revokeAgent({ teamId: team.id, agentTokenId: agent.id });
      await utils.agentToken.getMany.invalidate();
      toast({ title: _(msg`Agent revoked`), duration: 5000 });
      setOpen(false);
    } catch {
      toast({
        title: _(msg`An error occurred`),
        description: _(msg`Something went wrong. Please try again later.`),
        variant: 'destructive',
        duration: 5000,
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => !isPending && setOpen(value)}>
      <DialogTrigger asChild>
        <Button variant="destructive" size="sm" data-testid={`agent-revoke-${agent.id}`}>
          <Trans>Revoke</Trans>
        </Button>
      </DialogTrigger>

      <DialogContent className="max-w-lg" position="center">
        <DialogHeader>
          <DialogTitle>
            <Trans>Revoke "{agent.name}"?</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              The token stops working at once and cannot be turned on again. Drafts the agent prepared stay. The audit
              trail keeps the agent's name.
            </Trans>
          </DialogDescription>
        </DialogHeader>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid="agent-revoke-submit"
            loading={isPending}
            onClick={() => void onRevoke()}
          >
            <Trans>Revoke</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
