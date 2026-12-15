'use client';

import { ActivityIcon, CalendarClockIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ExportButton } from '@/components/common/export-button';
import { Pager } from '@/components/common/pager';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Badge } from '@/components/ui/badge';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useTestRuns } from '@/lib/api/test-runs';
import { formatDuration, formatRelative } from '@/lib/format';
import { MODULE_INFO } from '@/lib/modules';
import { RunStatusBadge } from './run-status-badge';

const PAGE_SIZE = 20;

/** Paginated audit history, either for one project or across the organization. */
export function RunsTable({
  projectId,
  emptyAction,
}: {
  projectId?: string;
  emptyAction?: React.ReactNode;
}) {
  const [page, setPage] = useState(1);
  const runs = useTestRuns({ ...(projectId ? { projectId } : {}), page, pageSize: PAGE_SIZE });

  if (runs.isPending) {
    return <LoadingRows rows={4} />;
  }
  if (runs.isError) {
    return <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />;
  }
  const { items, total } = runs.data;
  if (total === 0) {
    return (
      <Empty className="border border-dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ActivityIcon />
          </EmptyMedia>
          <EmptyTitle>No audits yet</EmptyTitle>
          <EmptyDescription>Run the first audit to see results and history here.</EmptyDescription>
        </EmptyHeader>
        {emptyAction}
      </Empty>
    );
  }

  return (
    <div className="space-y-3">
      {projectId ? (
        <div className="flex justify-end">
          <ExportButton path={`/projects/${projectId}/test-runs/export`} />
        </div>
      ) : null}
      <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
        <Table>
          <TableHeader>
            <TableRow>
              {projectId ? null : <TableHead>Project</TableHead>}
              <TableHead>Status</TableHead>
              <TableHead>Modules</TableHead>
              <TableHead>Started</TableHead>
              <TableHead className="text-right">Duration</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((run) => (
              <TableRow key={run.id} className="relative">
                {projectId ? null : (
                  <TableCell className="font-medium">
                    <Link href={`/audits/${run.id}`} className="after:absolute after:inset-0">
                      {run.projectName}
                    </Link>
                  </TableCell>
                )}
                <TableCell>
                  {projectId ? (
                    <Link href={`/audits/${run.id}`} className="after:absolute after:inset-0">
                      <RunStatusBadge status={run.status} />
                    </Link>
                  ) : (
                    <RunStatusBadge status={run.status} />
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap gap-1">
                    {run.modules.map((module) => (
                      <Badge key={module} variant="outline">
                        {MODULE_INFO[module].label}
                      </Badge>
                    ))}
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    {formatRelative(run.createdAt)}
                    {run.trigger === 'SCHEDULE' ? (
                      <CalendarClockIcon className="size-3.5" aria-label="Scheduled audit">
                        <title>Scheduled audit</title>
                      </CalendarClockIcon>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums text-muted-foreground">
                  {formatDuration(run.startedAt, run.completedAt)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pager page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />
    </div>
  );
}
