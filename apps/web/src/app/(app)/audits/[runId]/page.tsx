'use client';

import {
  type CrawlProgress,
  isTerminalRunStatus,
  type TestJobDto,
  type TestRunDetailDto,
} from '@qa/core';
import { AlertTriangleIcon, InfoIcon, RotateCcwIcon, SquareIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { JobStatusBadge, RunStatusBadge } from '@/components/audits/run-status-badge';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { AiSummaryCard } from '@/components/results/ai-summary-card';
import { RunHealth } from '@/components/results/run-health';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useRunProgress } from '@/hooks/use-run-progress';
import { useRunResults } from '@/lib/api/results';
import { useCancelTestRun, useRetryTestRun, useTestRun } from '@/lib/api/test-runs';
import { formatDate, formatDateTime, formatDuration } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { jobLabel, MODULE_INFO, MODULE_ORDER } from '@/lib/modules';
import { useActiveOrg } from '@/lib/org-context';
import { SCAN_LEVEL_INFO } from '@/lib/security';

const FINISHED = new Set(['COMPLETED', 'FAILED', 'SKIPPED', 'CANCELLED']);

function percentFromJobs(run: TestRunDetailDto): number {
  if (isTerminalRunStatus(run.status)) {
    return 100;
  }
  if (run.jobs.length === 0) {
    return 0;
  }
  const done = run.jobs.filter((job) => FINISHED.has(job.status)).length;
  return Math.round((done / run.jobs.length) * 100);
}

function jobNote(job: TestJobDto): string {
  if (job.errorMessage) {
    return job.errorMessage;
  }
  const message = job.result?.message;
  return typeof message === 'string' ? message : '';
}

function crawlOf(job: TestJobDto | undefined): CrawlProgress | null {
  const crawl = job?.result?.crawl;
  if (typeof crawl !== 'object' || crawl === null) {
    return null;
  }
  const value = (key: keyof CrawlProgress) => {
    const raw = (crawl as Record<string, unknown>)[key];
    return typeof raw === 'number' ? raw : 0;
  };
  return {
    discovered: value('discovered'),
    crawled: value('crawled'),
    failed: value('failed'),
    robotsBlocked: value('robotsBlocked'),
  };
}

/** The page limit the crawler actually applied (unverified domains are capped server-side). */
function effectiveMaxPages(job: TestJobDto | undefined): number | null {
  const policy = job?.result?.policy;
  if (typeof policy !== 'object' || policy === null) {
    return null;
  }
  const maxPages = (policy as Record<string, unknown>).maxPages;
  return typeof maxPages === 'number' ? maxPages : null;
}

function CrawlStat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="font-heading text-lg font-semibold tabular-nums">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

function RunActions({ run }: { run: TestRunDetailDto }) {
  const router = useRouter();
  const cancel = useCancelTestRun(run.id);
  const retry = useRetryTestRun(run.id);
  const active = !isTerminalRunStatus(run.status);
  const retryable = ['FAILED', 'PARTIAL', 'CANCELLED'].includes(run.status);

  return (
    <>
      {active ? (
        <Button
          variant="outline"
          disabled={cancel.isPending}
          onClick={() =>
            cancel.mutate(undefined, {
              onSuccess: () => toast.success('Audit cancelled'),
              onError: (error) => toast.error(errorMessage(error)),
            })
          }
        >
          <SquareIcon data-icon="inline-start" />
          Cancel
        </Button>
      ) : null}
      {retryable ? (
        <Button
          disabled={retry.isPending}
          onClick={() =>
            retry.mutate(undefined, {
              onSuccess: ({ id }) => {
                toast.success('Audit restarted');
                router.push(`/audits/${id}`);
              },
              onError: (error) => toast.error(errorMessage(error)),
            })
          }
        >
          <RotateCcwIcon data-icon="inline-start" />
          Run again
        </Button>
      ) : null}
    </>
  );
}

export default function AuditDetailPage() {
  const { runId } = useParams<{ runId: string }>();
  const { can, retention } = useActiveOrg();
  const run = useTestRun(runId);
  const live = useRunProgress(runId, run.data?.status);
  const results = useRunResults(runId, live?.status ?? run.data?.status);

  if (run.isPending) {
    return <LoadingRows rows={5} />;
  }
  if (run.isError) {
    return <ErrorState error={run.error} onRetry={() => void run.refetch()} />;
  }
  const data = run.data;
  const percent = live?.percent ?? percentFromJobs(data);
  const placeholderJobs = data.jobs.filter(
    (job) => job.result?.reason === 'NOT_IMPLEMENTED',
  ).length;
  const discoveryJobs = data.jobs.filter((job) => job.module === null);
  const jobGroups = [
    ...(discoveryJobs.length > 0 ? [{ label: 'Discovery & store data', jobs: discoveryJobs }] : []),
    ...MODULE_ORDER.filter((module) => data.modules.includes(module)).map((module) => ({
      label: MODULE_INFO[module].label,
      jobs: data.jobs.filter((job) => job.module === module),
    })),
  ];
  const crawl = live?.crawl ?? crawlOf(discoveryJobs[0]);
  const crawlCap = effectiveMaxPages(discoveryJobs[0]);

  return (
    <>
      <PageHeader
        title={`Audit · ${data.projectName}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <RunStatusBadge status={data.status} />
            <span>Started {formatDateTime(data.createdAt)}</span>
            <Link
              href={`/projects/${data.projectId}`}
              className="underline-offset-4 hover:underline"
            >
              View project
            </Link>
            {isTerminalRunStatus(data.status) ? (
              <>
                <Link
                  href={`/audits/${data.id}/compare`}
                  className="underline-offset-4 hover:underline"
                >
                  Compare
                </Link>
                <Link
                  href={`/reports?run=${data.id}`}
                  className="underline-offset-4 hover:underline"
                >
                  Report
                </Link>
              </>
            ) : null}
          </span>
        }
        actions={can('MEMBER') ? <RunActions run={data} /> : null}
      />

      {data.evidenceRemovedAt ? (
        <Alert>
          <InfoIcon />
          <AlertDescription>
            Screenshots, recordings, reports and page details of this audit were removed on{' '}
            {formatDate(data.evidenceRemovedAt)}: they are kept for {retention.evidenceDays} days.
            Its scores and issues stay.
          </AlertDescription>
        </Alert>
      ) : null}

      {results.data &&
      (isTerminalRunStatus(data.status) ||
        results.data.modules.some((card) => card.state === 'SCORED')) ? (
        <RunHealth results={results.data} />
      ) : null}

      <AiSummaryCard run={data} />

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Progress</CardTitle>
            <CardDescription>
              {isTerminalRunStatus(data.status)
                ? `Finished in ${formatDuration(data.startedAt ?? data.createdAt, data.completedAt)}`
                : 'Updating live'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Progress value={percent} aria-label="Audit progress" />
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span className="tabular-nums">{percent}% complete</span>
              <span>{data.jobs.length} jobs</span>
              {live ? (
                <span className="tabular-nums">
                  {live.jobs.running} running · {live.jobs.failed} failed
                </span>
              ) : null}
            </div>
            {crawl ? (
              <div className="grid grid-cols-2 gap-2 rounded-lg bg-muted/50 p-3 text-sm sm:grid-cols-4">
                <CrawlStat label="Pages crawled" value={crawl.crawled} />
                <CrawlStat label="Discovered" value={crawl.discovered} />
                <CrawlStat label="Errors" value={crawl.failed} />
                <CrawlStat label="Blocked by robots" value={crawl.robotsBlocked} />
              </div>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Configuration</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex flex-wrap gap-1">
              {data.modules.map((module) => (
                <Badge key={module} variant="outline">
                  {MODULE_INFO[module].label}
                </Badge>
              ))}
            </div>
            <p className="text-muted-foreground">
              Up to {data.configuration.maxPages} pages · depth {data.configuration.maxDepth} ·{' '}
              {data.configuration.viewports.length} viewports
              {data.modules.includes('SECURITY')
                ? ` · ${SCAN_LEVEL_INFO[data.configuration.securityScanLevel].label.toLowerCase()} security scan`
                : ''}
            </p>
            {crawlCap !== null && crawlCap < data.configuration.maxPages ? (
              <p className="text-amber-700 dark:text-amber-300">
                Crawl capped at {crawlCap} pages until the domain is verified.
              </p>
            ) : null}
            {data.trigger === 'SCHEDULE' ? (
              <p className="text-muted-foreground">Started by the project&apos;s schedule</p>
            ) : data.triggeredBy ? (
              <p className="text-muted-foreground">Triggered by {data.triggeredBy.name}</p>
            ) : null}
          </CardContent>
        </Card>
      </div>

      {data.status === 'FAILED' && data.errorMessage ? (
        <Alert variant="destructive">
          <AlertTriangleIcon />
          <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{data.errorMessage}</span>
            <Link
              href={`/projects/${data.projectId}/settings`}
              className="font-medium underline underline-offset-4"
            >
              Project settings
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      {placeholderJobs > 0 ? (
        <Alert>
          <InfoIcon />
          <AlertDescription>
            {placeholderJobs} job(s) were skipped because their engine ships in a later phase of the
            delivery plan. The pipeline itself (queueing, fan-out, live progress) ran for real.
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Jobs</CardTitle>
          <CardDescription>
            Each module runs as independent jobs; one failure never hides the others.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Module</TableHead>
                <TableHead>Check</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Attempts</TableHead>
                <TableHead className="text-right">Duration</TableHead>
                <TableHead>Note</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {jobGroups.flatMap(({ label, jobs }) =>
                jobs.map((job, index) => (
                  <TableRow key={job.id}>
                    <TableCell className="font-medium">{index === 0 ? label : ''}</TableCell>
                    <TableCell>{jobLabel(job.jobType)}</TableCell>
                    <TableCell>
                      <JobStatusBadge status={job.status} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{job.attempts}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatDuration(job.startedAt, job.completedAt)}
                    </TableCell>
                    <TableCell className="max-w-xs truncate text-muted-foreground">
                      {jobNote(job)}
                    </TableCell>
                  </TableRow>
                )),
              )}
              {data.jobs.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    Waiting for the orchestrator to schedule jobs…
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  );
}
