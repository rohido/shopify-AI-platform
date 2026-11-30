'use client';

import { GaugeIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { RunStatusBadge } from '@/components/audits/run-status-badge';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { ScoreValue } from '@/components/issues/issue-badges';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useProjectOverview } from '@/lib/api/projects';
import { formatRelative } from '@/lib/format';
import { MODULE_INFO, MODULE_ORDER } from '@/lib/modules';

export default function ProjectOverviewPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const overview = useProjectOverview(projectId);

  if (overview.isPending) {
    return <LoadingRows rows={3} />;
  }
  if (overview.isError) {
    return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  }
  const { runs, recentRuns, scores, project } = overview.data;

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card>
        <CardHeader>
          <CardDescription className="flex items-center gap-2">
            <GaugeIcon className="size-4" />
            Overall health
          </CardDescription>
          <CardTitle className="text-3xl">
            <ScoreValue score={scores.overall} />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {scores.testRunId ? (
            <>
              <ul className="space-y-1">
                {MODULE_ORDER.filter((module) => module in scores.modules).map((module) => (
                  <li key={module} className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{MODULE_INFO[module].label}</span>
                    <ScoreValue score={scores.modules[module] ?? null} />
                  </li>
                ))}
              </ul>
              <Link
                href={`/audits/${scores.testRunId}`}
                className="text-xs underline-offset-4 hover:underline"
              >
                From the latest scored audit
              </Link>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              Run an SEO or Security audit to get 0–100 health scores per module.
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardDescription>Audits</CardDescription>
          <CardTitle className="text-3xl tabular-nums">{runs.total}</CardTitle>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {runs.active > 0 ? `${runs.active} running now` : 'None running'}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardDescription>Last completed audit</CardDescription>
          <CardTitle className="text-xl">
            {runs.lastCompletedAt ? formatRelative(runs.lastCompletedAt) : 'Never'}
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          Crawl limits: {project.configuration.maxPages} pages, depth{' '}
          {project.configuration.maxDepth}
        </CardContent>
      </Card>

      <Card className="lg:col-span-3">
        <CardHeader>
          <CardTitle>Recent audits</CardTitle>
          <CardDescription>Latest five runs for this store.</CardDescription>
        </CardHeader>
        <CardContent>
          {recentRuns.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No audits yet. Start one from the top right.
            </p>
          ) : (
            <ul className="divide-y">
              {recentRuns.map((run) => (
                <li key={run.id}>
                  <Link
                    href={`/audits/${run.id}`}
                    className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-foreground"
                  >
                    <RunStatusBadge status={run.status} />
                    <span className="flex items-center gap-3">
                      {run.overallScore !== null ? <ScoreValue score={run.overallScore} /> : null}
                      <span className="text-muted-foreground">{formatRelative(run.createdAt)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
