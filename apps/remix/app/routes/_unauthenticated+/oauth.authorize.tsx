import { authClient } from '@documenso/auth/client';
import { getOptionalSession } from '@documenso/auth/server/lib/utils/get-session';
import { AGENT_OAUTH_MEMBER_SCOPES, IS_AGENT_OAUTH_ENABLED } from '@documenso/lib/constants/agent-oauth';
import { AGENT_SCOPES, type AgentScope } from '@documenso/lib/constants/agent-token';
import { formatPath, getBasePath } from '@documenso/lib/constants/app';
import { SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN_CODE } from '@documenso/lib/constants/credential-step-up';
import { getApiTokenStepUpMessage } from '@documenso/lib/constants/credential-step-up-messages';
import { AppError } from '@documenso/lib/errors/app-error';
import {
  isHeldForTwoFactorSetup,
  isTwoFactorSetupPath,
  STAFF_TWO_FACTOR_SETUP_PATH,
} from '@documenso/lib/server-only/2fa/staff-two-factor-requirement';
import {
  checkAgentOAuthAuthorizeRequest,
  getAgentOAuthConsentTeams,
  readAgentOAuthAuthorizeParams,
} from '@documenso/lib/server-only/agent-oauth/oauth-authorize';
import { getInPersonLockId } from '@documenso/lib/server-only/in-person/in-person-lock';
import { trpc } from '@documenso/trpc/react';
import { Alert, AlertDescription } from '@documenso/ui/primitives/alert';
import { Button } from '@documenso/ui/primitives/button';
import { Checkbox } from '@documenso/ui/primitives/checkbox';
import { Input } from '@documenso/ui/primitives/input';
import { Label } from '@documenso/ui/primitives/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@documenso/ui/primitives/select';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useState } from 'react';
import { redirect } from 'react-router';

import { AGENT_SCOPE_LABELS } from '~/components/dialogs/agent-token-dialogs';
import { appMetaTags } from '~/utils/meta';

import type { Route } from './+types/oauth.authorize';

export function meta() {
  return appMetaTags(msg`Connect an assistant`);
}

/**
 * Solid Ten Sign: the consent page of the browser sign-in for agents (`/oauth/authorize`).
 *
 * An assistant sends the person here. The person signs in, picks the team and the
 * permissions, and presses Allow. The page is outside the signed-in layout because that
 * layout sends a signed-out visitor to the sign-in page without a way back; this loader
 * keeps the request in `returnTo`. It applies the same gates as that layout.
 *
 * The page cannot be shown in a frame of another site (the default `frame-ancestors 'self'`),
 * and Allow is a tRPC call, which has the CSRF check. The request is checked again on Allow.
 */
export async function loader({ request }: Route.LoaderArgs) {
  if (!IS_AGENT_OAUTH_ENABLED()) {
    throw new Response('Not Found', { status: 404 });
  }

  const url = new URL(request.url);

  const { session, user } = await getOptionalSession(request);

  if (!session || session.isEmbed) {
    throw redirect(`/signin?returnTo=${encodeURIComponent(`${url.pathname}${url.search}`)}`);
  }

  const inPersonLockId = await getInPersonLockId(session);

  if (inPersonLockId) {
    throw redirect(`/in-person/${inPersonLockId}`);
  }

  if (isHeldForTwoFactorSetup(user) && !isTwoFactorSetupPath(url.pathname, getBasePath())) {
    throw redirect(STAFF_TWO_FACTOR_SETUP_PATH);
  }

  const params = readAgentOAuthAuthorizeParams(url.searchParams);
  const check = await checkAgentOAuthAuthorizeRequest(params);

  if (check.status === 'invalid') {
    return { status: 'invalid' as const, message: check.message };
  }

  if (check.status === 'error') {
    // The program and its return address are known and allowed; it is told what was wrong.
    throw redirect(check.redirectUrl);
  }

  return {
    status: 'ok' as const,
    params,
    clientName: check.displayName,
    claimedName: check.claimedName,
    returnsTo: check.returnsTo,
    initialScopes: check.initialScopes,
    teams: await getAgentOAuthConsentTeams(user.id),
    email: user.email,
    twoFactorEnabled: user.twoFactorEnabled,
  };
}

const Card = ({ children }: { children: React.ReactNode }) => (
  <div
    className="w-full max-w-lg rounded-xl border border-border bg-background p-6 shadow-sm"
    data-testid="agent-oauth-card"
  >
    {children}
  </div>
);

export default function AgentOAuthAuthorizePage({ loaderData }: Route.ComponentProps) {
  const { _ } = useLingui();

  const ok = loaderData.status === 'ok' ? loaderData : null;

  const [teamId, setTeamId] = useState<number | null>(ok?.teams[0]?.id ?? null);
  const [scopes, setScopes] = useState<AgentScope[]>(ok?.initialScopes ?? []);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);

  const { mutateAsync: approve, isPending: isApproving } = trpc.agentOAuth.approve.useMutation();
  const { mutateAsync: deny, isPending: isDenying } = trpc.agentOAuth.deny.useMutation();

  if (!ok) {
    return (
      <Card>
        <h1 className="font-semibold text-foreground text-xl">
          <Trans>This connection request is not valid</Trans>
        </h1>
        <p className="mt-2 text-muted-foreground text-sm" data-testid="agent-oauth-invalid">
          {loaderData.status === 'invalid' ? loaderData.message : null}
        </p>
        <p className="mt-4 text-muted-foreground text-sm">
          <Trans>You can close this page. Nothing was connected.</Trans>
        </p>
      </Card>
    );
  }

  if (ok.teams.length === 0) {
    return (
      <Card>
        <h1 className="font-semibold text-foreground text-xl">
          <Trans>You are not a member of a team</Trans>
        </h1>
        <p className="mt-2 text-muted-foreground text-sm">
          <Trans>An assistant connects to one team. Ask your admin to add you to a team, then try again.</Trans>
        </p>
      </Card>
    );
  }

  const team = ok.teams.find((entry) => entry.id === teamId) ?? ok.teams[0];
  const allowedScopes = team.canManage
    ? AGENT_SCOPES
    : AGENT_SCOPES.filter((s) => AGENT_OAUTH_MEMBER_SCOPES.includes(s));
  const selectedScopes = scopes.filter((scope) => allowedScopes.includes(scope));

  const isBusy = isApproving || isDenying || isLeaving;

  const leave = (url: string) => {
    setIsLeaving(true);
    window.location.assign(url);
  };

  const onAllow = async () => {
    setErrorMessage(null);

    try {
      const { redirectUrl } = await approve({
        request: ok.params,
        teamId: team.id,
        scopes: selectedScopes,
        twoFactorCode: ok.twoFactorEnabled ? twoFactorCode : undefined,
      });

      leave(redirectUrl);
    } catch (err) {
      const error = AppError.parseError(err);

      if (error.code === SIGN_IN_AGAIN_TO_CHANGE_SIGN_IN_CODE) {
        setNeedsSignIn(true);

        return;
      }

      const stepUpMessage = getApiTokenStepUpMessage(error.code);

      setErrorMessage(stepUpMessage ? _(stepUpMessage) : error.message || _(msg`Something went wrong. Try again.`));
    }
  };

  const onCancel = async () => {
    setErrorMessage(null);

    try {
      const { redirectUrl } = await deny({ request: ok.params });

      if (redirectUrl) {
        leave(redirectUrl);
      } else {
        setErrorMessage(_(msg`Nothing was connected. You can close this page.`));
      }
    } catch {
      setErrorMessage(_(msg`Nothing was connected. You can close this page.`));
    }
  };

  return (
    <Card>
      <h1 className="font-semibold text-foreground text-xl" data-testid="agent-oauth-title">
        <Trans>Connect {ok.clientName} to Solid Ten Sign?</Trans>
      </h1>

      {ok.claimedName && (
        <p className="mt-1 text-muted-foreground text-xs" data-testid="agent-oauth-claimed-name">
          <Trans>The program gave its own name as "{ok.claimedName}". Solid Ten Sign cannot check that name.</Trans>
        </p>
      )}

      <p className="mt-2 text-muted-foreground text-sm">
        <Trans>
          It prepares documents and checks their status for you. It cannot send a document for signature and cannot
          sign: you review each draft and press Send.
        </Trans>
      </p>

      <p className="mt-2 text-muted-foreground text-sm">
        <Trans>
          You are signed in as <span className="font-medium text-foreground">{ok.email}</span>. The assistant acts as
          you in the team you pick.
        </Trans>
      </p>

      <div className="mt-5 space-y-5">
        {ok.teams.length > 1 ? (
          <div className="space-y-2">
            <Label>
              <Trans>Team</Trans>
            </Label>
            <Select value={String(team.id)} onValueChange={(value) => setTeamId(Number(value))} disabled={isBusy}>
              <SelectTrigger className="bg-background" data-testid="agent-oauth-team">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ok.teams.map((entry) => (
                  <SelectItem key={entry.id} value={String(entry.id)}>
                    {entry.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <p className="text-foreground text-sm">
            <Trans>
              Team: <span className="font-medium">{team.name}</span>
            </Trans>
          </p>
        )}

        <div className="space-y-3">
          <Label>
            <Trans>Permissions</Trans>
          </Label>

          {allowedScopes.map((scope) => (
            <div key={scope} className="flex items-start gap-3">
              <Checkbox
                id={`agent-oauth-scope-${scope}`}
                data-testid={`agent-oauth-scope-${scope}`}
                className="mt-0.5"
                disabled={isBusy}
                checked={selectedScopes.includes(scope)}
                onCheckedChange={(checked) =>
                  setScopes(
                    checked
                      ? AGENT_SCOPES.filter((s) => s === scope || selectedScopes.includes(s))
                      : selectedScopes.filter((s) => s !== scope),
                  )
                }
              />
              <Label htmlFor={`agent-oauth-scope-${scope}`} className="font-normal leading-snug">
                <span className="font-medium text-foreground">{_(AGENT_SCOPE_LABELS[scope].label)}</span>
                <span className="block text-muted-foreground text-sm">{_(AGENT_SCOPE_LABELS[scope].description)}</span>
              </Label>
            </div>
          ))}
        </div>

        {ok.twoFactorEnabled && (
          <div className="space-y-2">
            <Label htmlFor="agent-oauth-two-factor">
              <Trans>Authenticator or backup code</Trans>
            </Label>
            <Input
              id="agent-oauth-two-factor"
              data-testid="agent-oauth-two-factor"
              className="bg-background"
              autoComplete="one-time-code"
              disabled={isBusy}
              value={twoFactorCode}
              onChange={(event) => setTwoFactorCode(event.target.value)}
            />
          </div>
        )}

        <Alert variant="warning" data-testid="agent-oauth-returns-to">
          <AlertDescription>
            {ok.returnsTo.kind === 'loopback' ? (
              <Trans>
                Allow only if you started this connection yourself, just now. After you allow, you go back to a program
                on this computer.
              </Trans>
            ) : (
              <Trans>
                Allow only if you started this connection yourself, just now. After you allow, you go back to{' '}
                <span className="font-medium">{ok.returnsTo.host}</span>.
              </Trans>
            )}
            <span className="mt-1 block">
              <Trans>
                If another person sent you a link to this page, press Cancel: Allow would connect their assistant to
                your documents.
              </Trans>
            </span>
          </AlertDescription>
        </Alert>

        {needsSignIn && (
          <Alert variant="destructive" data-testid="agent-oauth-sign-in-again">
            <AlertDescription>
              <Trans>For your security, sign in again to connect an assistant. Then allow it within 10 minutes.</Trans>
            </AlertDescription>
            <Button
              type="button"
              variant="secondary"
              className="mt-3"
              onClick={() =>
                void authClient.signOut({
                  redirectPath: formatPath(
                    `/signin?returnTo=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`,
                  ),
                })
              }
            >
              <Trans>Sign out and sign in again</Trans>
            </Button>
          </Alert>
        )}

        {errorMessage && (
          <Alert variant="destructive" data-testid="agent-oauth-error">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        )}

        <div className="flex justify-end gap-3">
          <Button
            type="button"
            variant="secondary"
            disabled={isBusy}
            onClick={() => void onCancel()}
            data-testid="agent-oauth-cancel"
          >
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="button"
            loading={isApproving || isLeaving}
            disabled={isBusy || needsSignIn || selectedScopes.length === 0}
            onClick={() => void onAllow()}
            data-testid="agent-oauth-allow"
          >
            <Trans>Allow</Trans>
          </Button>
        </div>
      </div>
    </Card>
  );
}
