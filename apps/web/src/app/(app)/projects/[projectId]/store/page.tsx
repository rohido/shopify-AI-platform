'use client';

import { AlertTriangleIcon, CalendarClockIcon } from 'lucide-react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';
import { toast } from 'sonner';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { ConnectStoreCard } from '@/components/store/connect-store-card';
import { ConnectionCard } from '@/components/store/connection-card';
import { StoreDataBrowser } from '@/components/store/store-data-browser';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useStoreOverview } from '@/lib/api/store';
import { formatDate, formatDateTime } from '@/lib/format';
import { useActiveOrg } from '@/lib/org-context';

/** Shows the result of the Shopify OAuth redirect once, then cleans the URL. */
function OAuthResult({ projectId }: { projectId: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const error = params.get('error');
  const connected = params.get('connected');
  useEffect(() => {
    if (connected) {
      toast.success('Store connected — first sync started');
      router.replace(`/projects/${projectId}/store`);
    }
  }, [connected, projectId, router]);
  return error ? (
    <Alert variant="destructive">
      <AlertTriangleIcon />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : null;
}

export default function ProjectStorePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { can } = useActiveOrg();
  const overview = useStoreOverview(projectId);

  if (overview.isPending) {
    return <LoadingRows rows={4} />;
  }
  if (overview.isError) {
    return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  }
  const { connection, counts, snapshotAt, platformAppAvailable, outboundAddresses, erasureDueAt } =
    overview.data;
  const connected = connection?.status === 'ACTIVE';

  return (
    <div className="space-y-4">
      <Suspense>
        <OAuthResult projectId={projectId} />
      </Suspense>
      {erasureDueAt ? (
        <Alert>
          <CalendarClockIcon />
          <AlertTitle>
            The store’s data is erased on {formatDate(erasureDueAt)} unless you connect it again
          </AlertTitle>
          <AlertDescription>
            That is everything that came through its app: findings about products, stock,
            collections and articles, and the reports that quote them. What audits saw on the public
            storefront stays.
          </AlertDescription>
        </Alert>
      ) : null}
      {connection ? (
        <ConnectionCard
          projectId={projectId}
          overview={overview.data}
          canSync={can('MEMBER')}
          canManage={can('ADMIN')}
        />
      ) : null}
      {!connected && can('ADMIN') ? (
        <ConnectStoreCard
          projectId={projectId}
          platformAppAvailable={platformAppAvailable}
          outboundAddresses={outboundAddresses}
          shopHint={connection?.shopDomain ?? ''}
          reason={connection ? 'Reconnect the store to resume syncing.' : null}
        />
      ) : null}
      {!connection && !can('ADMIN') ? (
        <Card>
          <CardHeader>
            <CardTitle>No store connected</CardTitle>
            <CardDescription>
              An admin of this workspace can connect the Shopify store.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}
      {counts.products + counts.collections + counts.articles + counts.pages > 0 ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Store data{snapshotAt ? ` as of ${formatDateTime(snapshotAt)}` : ''} · {counts.variants}{' '}
            variants · {counts.inventoryLevels} inventory rows · {counts.media} images
          </p>
          <StoreDataBrowser projectId={projectId} counts={counts} />
        </div>
      ) : null}
    </div>
  );
}
