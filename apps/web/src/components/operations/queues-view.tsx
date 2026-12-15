'use client';

import type { QueueName, QueueStatusDto } from '@qa/core';
import { CheckCircle2Icon, RotateCcwIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Pager } from '@/components/common/pager';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useFailedJobAction, useFailedJobs, useProblems, useQueues } from '@/lib/api/operations';
import { formatDateTime, formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/forms';

const PAGE_SIZE = 20;

/** Jobs of one queue that failed for good: why, for which store, and another try. */
function FailedJobs({ queue, onClose }: { queue: QueueName; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const jobs = useFailedJobs(queue, page, PAGE_SIZE);
  const act = useFailedJobAction(queue);

  const run = (jobId: string, action: 'retry' | 'discard') =>
    act.mutate(
      { jobId, action },
      {
        onSuccess: () => toast.success(action === 'retry' ? 'Job queued again' : 'Job removed'),
        onError: (error) => toast.error(errorMessage(error)),
      },
    );

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1">
          <CardTitle>Failed jobs in {queue}</CardTitle>
          <CardDescription>
            Kept for a week. Trying again starts the job from the beginning; an audit that has
            finished meanwhile ignores it.
          </CardDescription>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
          <XIcon />
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {jobs.isPending ? (
          <LoadingRows rows={3} />
        ) : jobs.isError ? (
          <ErrorState error={jobs.error} onRetry={() => void jobs.refetch()} />
        ) : jobs.data.total === 0 ? (
          <p className="text-sm text-muted-foreground">No failed jobs left in this queue.</p>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Job</TableHead>
                  <TableHead>Failed</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {jobs.data.items.map((job) => (
                  <TableRow key={job.id}>
                    <TableCell className="max-w-xl whitespace-normal">
                      <span className="font-medium">{job.name}</span>
                      {job.store ? (
                        <span className="text-muted-foreground"> · {job.store}</span>
                      ) : null}
                      <span className="block text-xs wrap-anywhere text-muted-foreground">
                        {job.reason || 'No reason given'} · {job.attempts}{' '}
                        {job.attempts === 1 ? 'attempt' : 'attempts'}
                      </span>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {job.failedAt ? formatDateTime(job.failedAt) : '—'}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={act.isPending}
                          onClick={() => run(job.id, 'retry')}
                        >
                          <RotateCcwIcon data-icon="inline-start" />
                          Try again
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Remove ${job.name}`}
                          disabled={act.isPending}
                          onClick={() => run(job.id, 'discard')}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager page={page} pageSize={PAGE_SIZE} total={jobs.data.total} onPage={setPage} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function QueueRow({ queue, onFailed }: { queue: QueueStatusDto; onFailed: () => void }) {
  return (
    <TableRow>
      <TableCell className="font-medium">{queue.name}</TableCell>
      <TableCell className="text-right tabular-nums">
        {queue.failed > 0 ? (
          <Button
            size="xs"
            variant="destructive"
            aria-label={`Show ${queue.failed} failed jobs in ${queue.name}`}
            onClick={onFailed}
          >
            {queue.failed}
          </Button>
        ) : (
          0
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {queue.waiting}
        {queue.oldestWaitingAt ? (
          <span className="block text-xs text-muted-foreground">
            since {formatRelative(queue.oldestWaitingAt)}
          </span>
        ) : null}
      </TableCell>
      <TableCell className="text-right tabular-nums">{queue.active}</TableCell>
      <TableCell className="text-right tabular-nums">{queue.delayed}</TableCell>
      <TableCell className="text-right tabular-nums">{queue.completed}</TableCell>
      <TableCell className="text-right tabular-nums">{queue.workers}</TableCell>
    </TableRow>
  );
}

/** What the worker that keeps watch found on the server (P13-04). */
function Problems() {
  const { data = [] } = useProblems();
  return data.map((problem) => (
    <Alert key={problem} variant="destructive">
      <TriangleAlertIcon />
      <AlertDescription>{problem}</AlertDescription>
    </Alert>
  ));
}

/** What the platform is working on, what waits and what failed (P13-05), for its operators. */
export function QueuesView() {
  const queues = useQueues();
  const [open, setOpen] = useState<QueueName | null>(null);

  if (queues.isPending) {
    return <LoadingRows rows={8} />;
  }
  if (queues.isError) {
    return <ErrorState error={queues.error} onRetry={() => void queues.refetch()} />;
  }
  const idle = queues.data.filter((queue) => queue.workers === 0).map((queue) => queue.name);
  const failed = queues.data.reduce((total, queue) => total + queue.failed, 0);

  return (
    <div className="space-y-4">
      {idle.length > 0 ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>
            {idle.length === queues.data.length
              ? 'No worker is running'
              : `No worker takes jobs from ${idle.join(', ')}`}
          </AlertTitle>
          <AlertDescription>
            Jobs wait until a worker that takes them starts (WORKER_QUEUES).
          </AlertDescription>
        </Alert>
      ) : failed === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CheckCircle2Icon className="size-4" />
          Every queue has a worker, and nothing has failed this week.
        </p>
      ) : null}
      {/* Without any worker nobody looks, and the alert above says it already. */}
      {idle.length < queues.data.length ? <Problems /> : null}
      {open ? <FailedJobs key={open} queue={open} onClose={() => setOpen(null)} /> : null}
      <div className="rounded-xl ring-1 ring-foreground/10">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Queue</TableHead>
              <TableHead className="text-right">Failed</TableHead>
              <TableHead className="text-right">Waiting</TableHead>
              <TableHead className="text-right">Running</TableHead>
              <TableHead className="text-right">Planned</TableHead>
              <TableHead className="text-right">Done today</TableHead>
              <TableHead className="text-right">Workers</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {queues.data.map((queue) => (
              <QueueRow key={queue.name} queue={queue} onFailed={() => setOpen(queue.name)} />
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
