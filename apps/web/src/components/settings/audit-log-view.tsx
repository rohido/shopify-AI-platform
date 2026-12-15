'use client';

import { AUDIT_LOG_AREAS, type AuditLogArea, type AuditLogEntryDto, SYSTEM_ACTOR } from '@qa/core';
import { ScrollTextIcon } from 'lucide-react';
import { useState } from 'react';
import { ExportButton } from '@/components/common/export-button';
import { type FilterOption, FilterSelect } from '@/components/common/filter-select';
import { Pager } from '@/components/common/pager';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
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
import {
  type AuditLogFilters,
  auditLogPath,
  useAuditLog,
  useAuditLogPeople,
} from '@/lib/api/audit-log';
import { formatDateTime } from '@/lib/format';
import { useActiveOrg } from '@/lib/org-context';

const PAGE_SIZE = 25;
const ALL = 'all';

const AREA_NAMES: Record<AuditLogArea, string> = {
  WORKSPACE: 'Workspace & people',
  PROJECTS: 'Projects',
  AUDITS: 'Audits & reports',
  INTEGRATIONS: 'Integrations',
};
const AREA_ITEMS: FilterOption[] = [
  { value: ALL, label: 'Everything' },
  ...AUDIT_LOG_AREAS.map((area) => ({ value: area, label: AREA_NAMES[area] })),
];
const PERIOD_ITEMS: FilterOption[] = [
  { value: ALL, label: 'All time' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
];

function Entry({ entry }: { entry: AuditLogEntryDto }) {
  const at = <time dateTime={entry.at}>{formatDateTime(entry.at)}</time>;
  return (
    <TableRow>
      <TableCell className="whitespace-normal sm:min-w-56">
        <span className="font-medium">{entry.title}</span>
        {entry.detail ? (
          <span className="block text-xs wrap-anywhere text-muted-foreground">{entry.detail}</span>
        ) : null}
        {/* A phone has no room for the column of times. */}
        <span className="block text-xs text-muted-foreground sm:hidden">{at}</span>
      </TableCell>
      <TableCell>
        {entry.actor ? (
          <>
            {entry.actor.name}
            <span className="block text-xs text-muted-foreground">{entry.actor.email}</span>
          </>
        ) : (
          <span className="text-muted-foreground">System</span>
        )}
      </TableCell>
      <TableCell className="hidden text-muted-foreground sm:table-cell">{at}</TableCell>
    </TableRow>
  );
}

/** Who did what in the workspace (P13-03), newest first, with filters and a CSV of what they show. */
export function AuditLogView() {
  const { orgId } = useActiveOrg();
  const [area, setArea] = useState(ALL);
  const [actor, setActor] = useState(ALL);
  const [days, setDays] = useState(ALL);
  const [page, setPage] = useState(1);
  const people = useAuditLogPeople();

  const filters: AuditLogFilters = {
    ...(area !== ALL ? { area: area as AuditLogArea } : {}),
    ...(actor !== ALL ? { actor } : {}),
    ...(days !== ALL ? { days: Number(days) } : {}),
  };
  const filtered = Object.keys(filters).length > 0;
  const log = useAuditLog({ ...filters, page, pageSize: PAGE_SIZE });
  const peopleItems: FilterOption[] = [
    { value: ALL, label: 'Everyone' },
    ...(people.data ?? []).map(({ id, name }) => ({ value: id, label: name })),
    { value: SYSTEM_ACTOR, label: 'System' },
  ];

  const filter = (set: (value: string) => void) => (value: string) => {
    set(value);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <FilterSelect
          label="Section"
          items={AREA_ITEMS}
          value={area}
          onChange={filter(setArea)}
          className="sm:w-48"
        />
        <FilterSelect
          label="Who"
          items={peopleItems}
          value={actor}
          onChange={filter(setActor)}
          className="sm:w-48"
        />
        <FilterSelect label="Period" items={PERIOD_ITEMS} value={days} onChange={filter(setDays)} />
        <div className="sm:ml-auto">
          <ExportButton path={`${auditLogPath(orgId)}/export`} params={filters} />
        </div>
      </div>

      {log.isPending ? (
        <LoadingRows rows={8} />
      ) : log.isError ? (
        <ErrorState error={log.error} onRetry={() => void log.refetch()} />
      ) : log.data.total === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ScrollTextIcon />
            </EmptyMedia>
            <EmptyTitle>{filtered ? 'Nothing matches these filters' : 'Nothing yet'}</EmptyTitle>
            <EmptyDescription>
              Changes to people, projects, audits and integrations are recorded here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <div className="rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>What</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead className="hidden sm:table-cell">When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {log.data.items.map((entry) => (
                  <Entry key={entry.id} entry={entry} />
                ))}
              </TableBody>
            </Table>
          </div>
          <Pager page={page} pageSize={PAGE_SIZE} total={log.data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
}
