import { trpc } from '@documenso/trpc/react';
import type { TGetAgentTokensResponse } from '@documenso/trpc/server/agent-token-router/schema';
import { Alert, AlertDescription, AlertTitle } from '@documenso/ui/primitives/alert';
import { Badge } from '@documenso/ui/primitives/badge';
import { DataTable, type DataTableColumnDef } from '@documenso/ui/primitives/data-table';
import { Skeleton } from '@documenso/ui/primitives/skeleton';
import { TableCell } from '@documenso/ui/primitives/table';
import { msg } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { TeamMemberRole } from '@prisma/client';
import { useMemo } from 'react';

import {
  AGENT_SCOPE_LABELS,
  AgentTokenCreateDialog,
  AgentTokenEditDialog,
  AgentTokenRevokeDialog,
} from '~/components/dialogs/agent-token-dialogs';
import { AgentConnectDialog } from '~/components/general/agent-connect-panel';
import { SettingsHeader } from '~/components/general/settings-header';
import { useOptionalCurrentTeam } from '~/providers/team';
import { appMetaTags } from '~/utils/meta';

export function meta() {
  return appMetaTags(msg`Agents`);
}

/**
 * Solid Ten Sign: Team Settings, Agents. One row per agent token: name, permissions, last use.
 */
export default function AgentsPage() {
  const { t, i18n } = useLingui();

  const team = useOptionalCurrentTeam();

  const isUnauthorized = !!team && team.currentTeamRole !== TeamMemberRole.ADMIN;

  const {
    data: agents,
    isLoading,
    isError,
  } = trpc.agentToken.getMany.useQuery(undefined, {
    enabled: !isUnauthorized,
  });

  const columns = useMemo(() => {
    return [
      {
        header: t`Name`,
        cell: ({ row }) => (
          <div>
            <span className="font-medium text-foreground">{row.original.name}</span>
            {row.original.oauthClientName ? (
              <span className="block text-muted-foreground text-xs" data-testid="agent-row-sign-in">
                <Trans>Connected by sign-in ({row.original.oauthClientName})</Trans>
              </span>
            ) : (
              <span className="block font-mono text-muted-foreground text-xs">{row.original.tokenPrefix}…</span>
            )}
            {row.original.createdByName && (
              <span className="block text-muted-foreground text-xs">
                <Trans>Added by {row.original.createdByName}</Trans>
              </span>
            )}
          </div>
        ),
      },
      {
        header: t`Permissions`,
        cell: ({ row }) => (
          <div className="flex flex-wrap gap-1">
            {row.original.scopes.map((scope) => (
              <Badge key={scope} variant="neutral" size="small">
                {i18n._(AGENT_SCOPE_LABELS[scope].label)}
              </Badge>
            ))}
          </div>
        ),
      },
      {
        header: t`Status`,
        cell: ({ row }) => {
          if (row.original.revokedAt) {
            return (
              <Badge variant="destructive" size="small">
                <Trans>Revoked</Trans>
              </Badge>
            );
          }

          if (row.original.expiresAt && row.original.expiresAt < new Date()) {
            return (
              <Badge variant="destructive" size="small">
                <Trans>Expired</Trans>
              </Badge>
            );
          }

          return row.original.expiresAt ? (
            <span className="text-muted-foreground">
              <Trans>Expires {i18n.date(row.original.expiresAt)}</Trans>
            </span>
          ) : (
            <span className="text-muted-foreground">
              <Trans>Active</Trans>
            </span>
          );
        },
      },
      {
        header: t`Last Used`,
        cell: ({ row }) =>
          row.original.lastUsedAt ? (
            <span className="text-foreground">{i18n.date(row.original.lastUsedAt)}</span>
          ) : (
            <span className="text-muted-foreground">
              <Trans>Never</Trans>
            </span>
          ),
      },
      {
        header: t`Actions`,
        cell: ({ row }) =>
          row.original.revokedAt ? null : (
            <div className="flex gap-2">
              <AgentTokenEditDialog agent={row.original} />
              <AgentTokenRevokeDialog agent={row.original} />
            </div>
          ),
      },
    ] satisfies DataTableColumnDef<TGetAgentTokensResponse[number]>[];
  }, []);

  return (
    <div>
      <SettingsHeader
        hideDivider
        title={<Trans>Agents</Trans>}
        subtitle={
          <Trans>
            Agents prepare documents and check their status for you. An agent cannot send a document for signature and
            cannot sign: you review each draft and press Send. Each agent has its own token and its own permissions.
          </Trans>
        }
      >
        {!isUnauthorized && (
          <div className="flex flex-shrink-0 gap-2">
            <AgentConnectDialog />
            <AgentTokenCreateDialog />
          </div>
        )}
      </SettingsHeader>

      {isUnauthorized ? (
        <Alert className="flex flex-col items-center justify-between gap-4 p-6 md:flex-row" variant="warning">
          <div>
            <AlertTitle>
              <Trans>Unauthorized</Trans>
            </AlertTitle>
            <AlertDescription className="mr-2">
              <Trans>You need to be an admin to manage agents.</Trans>
            </AlertDescription>
          </div>
        </Alert>
      ) : (
        <DataTable
          columns={columns}
          data={agents ?? []}
          perPage={0}
          currentPage={0}
          totalPages={0}
          error={{
            enable: isError,
          }}
          emptyState={
            <div className="flex h-60 flex-col items-center justify-center gap-y-4 text-muted-foreground/60">
              <p>
                <Trans>You have no agents yet. Add one to let an assistant prepare drafts for you.</Trans>
              </p>
            </div>
          }
          skeleton={{
            enable: isLoading,
            rows: 3,
            component: (
              <>
                <TableCell>
                  <Skeleton className="h-4 w-24 rounded-full" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-4 w-24 rounded-full" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-4 w-16 rounded-full" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-4 w-16 rounded-full" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-4 w-12 rounded-full" />
                </TableCell>
              </>
            ),
          }}
        />
      )}
    </div>
  );
}
