'use client';

import type { StoreOverviewDto } from '@qa/core';
import { RefreshCwIcon, StoreIcon, UnplugIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { useDisconnectStore, useSyncStore } from '@/lib/api/store';
import { formatDateTime, formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';
import {
  CONNECTION_MODE_LABELS,
  CONNECTION_STATUS_META,
  SYNC_STATUS_META,
  SYNC_TRIGGER_LABELS,
} from '@/lib/store';
import { TONE_CLASSES } from '@/lib/tones';

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
}

/** Connected store: shop facts, status, scopes, last sync with counts, sync and disconnect actions. */
export function ConnectionCard({
  projectId,
  overview,
  canSync,
  canManage,
}: {
  projectId: string;
  overview: StoreOverviewDto;
  canSync: boolean;
  canManage: boolean;
}) {
  const sync = useSyncStore(projectId);
  const disconnect = useDisconnectStore(projectId);
  const { graceDays } = useActiveOrg().retention;
  const connection = overview.connection;
  if (!connection) {
    return null;
  }
  const status = CONNECTION_STATUS_META[connection.status];
  const last = connection.lastSync;
  const syncing = last?.status === 'PENDING' || last?.status === 'RUNNING';

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <StoreIcon className="size-4" />
          {connection.shop?.name ?? connection.shopDomain}
          <Badge className={TONE_CLASSES[status.tone]}>{status.label}</Badge>
        </CardTitle>
        <CardDescription className="break-all">{connection.shopDomain}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {connection.statusMessage ? (
          <Alert variant={connection.status === 'ACTIVE' ? 'default' : 'destructive'}>
            <AlertDescription>{connection.statusMessage}</AlertDescription>
          </Alert>
        ) : null}
        {connection.missingScopes.length > 0 ? (
          <Alert>
            <AlertDescription>
              Missing access: {connection.missingScopes.join(', ')}. Some data won’t sync until the
              app is granted these scopes.
            </AlertDescription>
          </Alert>
        ) : null}
        <dl className="space-y-1.5">
          <Fact
            label="Connected via"
            value={`${CONNECTION_MODE_LABELS[connection.mode]}${connection.usesProjectApp ? ' · client app' : ''}`}
          />
          {connection.shop ? (
            <>
              <Fact label="Primary domain" value={connection.shop.primaryDomain} />
              <Fact label="Plan" value={connection.shop.planName ?? '—'} />
              <Fact
                label="Currency"
                value={`${connection.shop.currencyCode} · ${connection.shop.timezone}`}
              />
            </>
          ) : null}
          <Fact label="Connected" value={formatDateTime(connection.connectedAt)} />
          <Fact
            label="Last sync"
            value={
              last ? (
                <span className="flex flex-wrap items-center gap-2">
                  <Badge className={TONE_CLASSES[SYNC_STATUS_META[last.status].tone]}>
                    {SYNC_STATUS_META[last.status].label}
                  </Badge>
                  <span className="text-muted-foreground">
                    {formatRelative(last.completedAt ?? last.createdAt)} ·{' '}
                    {SYNC_TRIGGER_LABELS[last.trigger]}
                  </span>
                </span>
              ) : (
                'Never'
              )
            }
          />
          {last?.errorMessage ? (
            <Fact
              label="Error"
              value={<span className="text-destructive">{last.errorMessage}</span>}
            />
          ) : null}
        </dl>
      </CardContent>
      {canSync || canManage ? (
        <CardFooter className="flex flex-wrap gap-2">
          {canSync && connection.status === 'ACTIVE' ? (
            <Button
              variant="outline"
              disabled={syncing || sync.isPending}
              onClick={() =>
                sync.mutate(undefined, {
                  onSuccess: () => toast.success('Sync started'),
                  onError: (error) => toast.error(errorMessage(error)),
                })
              }
            >
              <RefreshCwIcon
                data-icon="inline-start"
                className={syncing ? 'animate-spin' : undefined}
              />
              {syncing ? 'Syncing…' : 'Sync now'}
            </Button>
          ) : null}
          {canManage ? (
            <AlertDialog>
              <AlertDialogTrigger
                render={
                  <Button variant="ghost">
                    <UnplugIcon data-icon="inline-start" />
                    Disconnect
                  </Button>
                }
              />
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Disconnect {connection.shop?.name ?? connection.shopDomain}?
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    Stored tokens and all synced store data are deleted now, and findings about the
                    store’s records after {graceDays} days unless you connect it again. To revoke
                    access completely, also uninstall the app in the Shopify admin.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() =>
                      disconnect.mutate(undefined, {
                        onSuccess: () => toast.success('Store disconnected'),
                        onError: (error) => toast.error(errorMessage(error)),
                      })
                    }
                  >
                    Disconnect
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </CardFooter>
      ) : null}
    </Card>
  );
}
