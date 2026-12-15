'use client';

import {
  AUDIT_MODULES,
  FINDING_TYPES,
  ISSUE_SORTS,
  ISSUE_STATUSES,
  type IssueDto,
  type IssueSort,
  type IssueStatus,
  SEVERITIES,
} from '@qa/core';
import {
  BugIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useDeferredValue, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { downloadUrl } from '@/lib/api/exports';
import { type IssueFilters, useBulkUpdateIssues, useIssues } from '@/lib/api/issues';
import { useProjects } from '@/lib/api/projects';
import { formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { FINDING_TYPE_LABELS, ISSUE_STATUS_META, SEVERITY_META } from '@/lib/issues';
import { MODULE_INFO } from '@/lib/modules';
import { useActiveOrg } from '@/lib/org-context';
import { pathOf } from '@/lib/pages';
import { AdviceBadge, FindingTypeBadge, IssueStatusBadge, SeverityBadge } from './issue-badges';
import { IssueDrawer } from './issue-drawer';

const PAGE_SIZE = 25;
const ALL = 'all';

const option = (value: string, label: string) => ({ value, label });
const FILTERS = {
  module: [
    option(ALL, 'All modules'),
    ...AUDIT_MODULES.map((m) => option(m, MODULE_INFO[m].label)),
  ],
  severity: [
    option(ALL, 'All severities'),
    ...SEVERITIES.map((s) => option(s, SEVERITY_META[s].label)),
  ],
  findingType: [
    option(ALL, 'All types'),
    ...FINDING_TYPES.map((type) => option(type, FINDING_TYPE_LABELS[type])),
  ],
  status: [
    option('ACTIVE', 'Needs work'),
    option('RESOLVED', 'Resolved'),
    ...ISSUE_STATUSES.map((status) => option(status, ISSUE_STATUS_META[status].label)),
    option(ALL, 'All statuses'),
  ],
  sort: ISSUE_SORTS.map((sort) =>
    option(
      sort,
      {
        severity: 'Most severe',
        recent: 'Recently seen',
        oldest: 'Oldest',
        occurrences: 'Most frequent',
      }[sort],
    ),
  ),
} as const;

type FilterKey = 'projectId' | 'module' | 'severity' | 'findingType' | 'status' | 'sort';

/**
 * Second line of an issue row: where it is (page path) and what was found. Store records and
 * groups are keyed by ids/hashes nobody can read, so their detail is shown instead.
 */
function issueContext(issue: IssueDto): string {
  const readableKey = /^https?:\/\//.test(issue.entityKey) || issue.entityKey.startsWith('/');
  const where = issue.pageUrl ? pathOf(issue.pageUrl) : readableKey ? issue.entityKey : null;
  return [where, issue.detail].filter(Boolean).join(' · ');
}

function FilterSelect({
  label,
  items,
  value,
  onChange,
  className = 'sm:w-40',
}: {
  label: string;
  items: readonly { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <Select items={items} value={value} onValueChange={(next) => next && onChange(next)}>
      <SelectTrigger className={`w-full ${className}`} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function BulkBar({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const [status, setStatus] = useState<IssueStatus>('IN_PROGRESS');
  const bulk = useBulkUpdateIssues();
  const items = ISSUE_STATUSES.map((value) => option(value, ISSUE_STATUS_META[value].label));
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 p-2 text-sm">
      <span className="px-1 font-medium">{ids.length} selected</span>
      <FilterSelect
        label="New status"
        items={items}
        value={status}
        onChange={(value) => setStatus(value as IssueStatus)}
      />
      <Button
        size="sm"
        disabled={bulk.isPending}
        onClick={() =>
          bulk.mutate(
            { ids, status },
            {
              onSuccess: ({ updated }) => {
                toast.success(`${updated} issue(s) updated`);
                onDone();
              },
              onError: (error) => toast.error(errorMessage(error)),
            },
          )
        }
      >
        Apply
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>
        Clear
      </Button>
    </div>
  );
}

/**
 * Filterable, sortable, paginated issue list with bulk status changes and the issue drawer.
 * Every filter lives in the URL, so views are shareable and survive reloads.
 */
export function IssuesView({
  projectId,
  showProjectFilter = false,
  scope,
}: {
  projectId?: string;
  showProjectFilter?: boolean;
  /** Fixed filters for embedded lists (e.g. one audit's product issues); not shown in the URL. */
  scope?: Pick<IssueFilters, 'testRunId' | 'module' | 'category'>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { can, orgId } = useActiveOrg();
  const projects = useProjects();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDeferredValue(search.trim());
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const get = (key: string) => params.get(key) ?? undefined;
  const status = get('status') ?? 'ACTIVE';
  const page = Number(get('page') ?? '1') || 1;

  const setParams = useCallback(
    (changes: Record<string, string | undefined>) => {
      const next = new URLSearchParams(params);
      for (const [key, value] of Object.entries(changes)) {
        if (value === undefined || value === '' || (value === ALL && key !== 'status')) {
          next.delete(key);
        } else {
          next.set(key, value);
        }
      }
      if (!('page' in changes)) {
        next.delete('page');
      }
      router.replace(`${pathname}?${next}`, { scroll: false });
    },
    [params, pathname, router],
  );

  // The search box is local state; the debounced text is mirrored into the URL.
  useEffect(() => {
    if (q !== (params.get('q') ?? '')) {
      setParams({ q });
    }
  }, [q, params, setParams]);

  const filters: IssueFilters = {
    page,
    pageSize: PAGE_SIZE,
    sort: (get('sort') as IssueSort | undefined) ?? 'severity',
    ...(projectId ? { projectId } : get('projectId') ? { projectId: get('projectId') } : {}),
    ...(get('testRunId') ? { testRunId: get('testRunId') } : {}),
    ...(get('ruleId') ? { ruleId: get('ruleId') } : {}),
    ...(get('pageUrl') ? { pageUrl: get('pageUrl') } : {}),
    ...(get('module') ? { module: get('module') as IssueFilters['module'] } : {}),
    ...(get('severity') ? { severity: get('severity') as IssueFilters['severity'] } : {}),
    ...(get('findingType')
      ? { findingType: get('findingType') as IssueFilters['findingType'] }
      : {}),
    ...(status !== ALL ? { status: status as IssueFilters['status'] } : {}),
    ...(q ? { q } : {}),
    ...scope,
  };
  const { page: _page, pageSize: _pageSize, ...exportFilters } = filters;
  const issues = useIssues(filters);
  const drawerId = get('issue') ?? null;
  const scoped = ['testRunId', 'ruleId', 'pageUrl'].filter((key) => params.has(key));
  const pageCount = issues.data ? Math.max(1, Math.ceil(issues.data.total / PAGE_SIZE)) : 1;
  const visibleIds = issues.data?.items.map((issue) => issue.id) ?? [];
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  const filterValue = (key: FilterKey) =>
    key === 'status' ? status : (get(key) ?? (key === 'sort' ? 'severity' : ALL));
  const projectItems = [
    option(ALL, 'All projects'),
    ...(projects.data ?? []).map((p) => option(p.id, p.name)),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative w-full sm:w-72">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search issues"
            placeholder="Search title, URL or rule"
            className="pl-8"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        {showProjectFilter ? (
          <FilterSelect
            label="Project"
            items={projectItems}
            value={filterValue('projectId')}
            onChange={(v) => setParams({ projectId: v })}
            className="sm:w-44"
          />
        ) : null}
        {scope?.module ? null : (
          <FilterSelect
            label="Module"
            items={FILTERS.module}
            value={filterValue('module')}
            onChange={(v) => setParams({ module: v })}
          />
        )}
        <FilterSelect
          label="Severity"
          items={FILTERS.severity}
          value={filterValue('severity')}
          onChange={(v) => setParams({ severity: v })}
        />
        <FilterSelect
          label="Finding type"
          items={FILTERS.findingType}
          value={filterValue('findingType')}
          onChange={(v) => setParams({ findingType: v })}
        />
        <FilterSelect
          label="Status"
          items={FILTERS.status}
          value={filterValue('status')}
          onChange={(v) => setParams({ status: v })}
        />
        <FilterSelect
          label="Sort by"
          items={FILTERS.sort}
          value={filterValue('sort')}
          onChange={(v) => setParams({ sort: v })}
        />
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<a href={downloadUrl('/issues/export', orgId, exportFilters)} download />}
        >
          <DownloadIcon data-icon="inline-start" />
          Export CSV
        </Button>
      </div>

      {scoped.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>
            Showing issues for {scoped.includes('testRunId') ? 'one audit' : ''}
            {scoped.includes('ruleId') ? ` · check ${get('ruleId')}` : ''}
            {scoped.includes('pageUrl') ? ` · ${pathOf(get('pageUrl') ?? '')}` : ''}
          </span>
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              setParams({ testRunId: undefined, ruleId: undefined, pageUrl: undefined })
            }
          >
            <XIcon data-icon="inline-start" />
            Clear scope
          </Button>
        </div>
      ) : null}

      {can('MEMBER') && selected.size > 0 ? (
        <BulkBar ids={[...selected]} onDone={() => setSelected(new Set())} />
      ) : null}

      {issues.isPending ? (
        <LoadingRows rows={8} />
      ) : issues.isError ? (
        <ErrorState error={issues.error} onRetry={() => void issues.refetch()} />
      ) : issues.data.total === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BugIcon />
            </EmptyMedia>
            <EmptyTitle>
              {params.size > 0 || q ? 'No issues match these filters' : 'No open issues'}
            </EmptyTitle>
            <EmptyDescription>
              Issues appear here after an SEO or Security audit. Fixed issues are verified
              automatically on the next audit.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{issues.data.total} issue(s)</p>
          <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  {can('MEMBER') ? (
                    <TableHead className="w-8">
                      <Checkbox
                        aria-label="Select all issues on this page"
                        checked={allSelected}
                        onCheckedChange={(checked) =>
                          setSelected(
                            checked
                              ? new Set([...selected, ...visibleIds])
                              : new Set([...selected].filter((id) => !visibleIds.includes(id))),
                          )
                        }
                      />
                    </TableHead>
                  ) : null}
                  <TableHead>Severity</TableHead>
                  <TableHead>Issue</TableHead>
                  <TableHead>Module</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Seen</TableHead>
                  <TableHead>Last detected</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {issues.data.items.map((issue) => (
                  <TableRow
                    key={issue.id}
                    className="cursor-pointer"
                    onClick={() => setParams({ issue: issue.id, page: String(page) })}
                  >
                    {can('MEMBER') ? (
                      <TableCell onClick={(event) => event.stopPropagation()}>
                        <Checkbox
                          aria-label={`Select ${issue.title}`}
                          checked={selected.has(issue.id)}
                          onCheckedChange={(checked) => {
                            const next = new Set(selected);
                            if (checked) {
                              next.add(issue.id);
                            } else {
                              next.delete(issue.id);
                            }
                            setSelected(next);
                          }}
                        />
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <SeverityBadge severity={issue.severity} />
                    </TableCell>
                    <TableCell className="max-w-md">
                      <button
                        type="button"
                        className="block w-full truncate text-left font-medium"
                        onClick={(event) => {
                          event.stopPropagation();
                          setParams({ issue: issue.id, page: String(page) });
                        }}
                      >
                        {issue.title}
                      </button>
                      <span className="block truncate text-xs text-muted-foreground">
                        {issueContext(issue)}
                        {showProjectFilter ? ` · ${issue.projectName}` : ''}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {MODULE_INFO[issue.module].label}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <FindingTypeBadge findingType={issue.findingType} />
                        {issue.advisory ? <AdviceBadge /> : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <IssueStatusBadge status={issue.status} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {issue.occurrenceCount}×
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {formatRelative(issue.lastDetectedAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {pageCount > 1 ? (
            <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
              <span>
                Page {page} of {pageCount}
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Previous page"
                disabled={page <= 1}
                onClick={() => setParams({ page: String(page - 1) })}
              >
                <ChevronLeftIcon />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Next page"
                disabled={page >= pageCount}
                onClick={() => setParams({ page: String(page + 1) })}
              >
                <ChevronRightIcon />
              </Button>
            </div>
          ) : null}
        </>
      )}
      <IssueDrawer
        issueId={drawerId}
        onClose={() => setParams({ issue: undefined, page: String(page) })}
      />
    </div>
  );
}
