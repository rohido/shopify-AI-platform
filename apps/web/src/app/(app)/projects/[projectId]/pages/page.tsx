'use client';

import { PAGE_STATUS_FILTERS, PAGE_TYPES, type PageType } from '@qa/core';
import { FileSearchIcon, SearchIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useDeferredValue, useState } from 'react';
import { ExportButton } from '@/components/common/export-button';
import { FilterSelect } from '@/components/common/filter-select';
import { Pager } from '@/components/common/pager';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { PageDetailSheet } from '@/components/pages/page-detail-sheet';
import { Badge } from '@/components/ui/badge';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePages } from '@/lib/api/pages';
import { PAGE_TYPE_LABELS, pathOf, statusTone } from '@/lib/pages';

const PAGE_SIZE = 50;
const ALL = 'all';
const TYPE_ITEMS = [
  { value: ALL, label: 'All types' },
  ...PAGE_TYPES.map((type) => ({ value: type, label: PAGE_TYPE_LABELS[type] })),
];
const STATUS_ITEMS = [
  { value: ALL, label: 'All statuses' },
  ...PAGE_STATUS_FILTERS.map((status) => ({
    value: status,
    label: status === 'error' ? 'No response' : status,
  })),
];

export default function ProjectPagesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [type, setType] = useState<string>(ALL);
  const [status, setStatus] = useState<string>(ALL);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const q = useDeferredValue(search.trim());

  const pages = usePages(projectId, {
    page,
    pageSize: PAGE_SIZE,
    ...(type !== ALL ? { type: type as PageType } : {}),
    ...(status !== ALL ? { status: status as (typeof PAGE_STATUS_FILTERS)[number] } : {}),
    ...(q ? { q } : {}),
  });

  const resetPage =
    <T,>(setter: (value: T) => void) =>
    (value: T) => {
      setter(value);
      setPage(1);
    };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative sm:max-w-xs sm:flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search pages"
            placeholder="Search URL or title"
            className="pl-8"
            value={search}
            onChange={(event) => resetPage(setSearch)(event.target.value)}
          />
        </div>
        <FilterSelect
          label="Page type"
          items={TYPE_ITEMS}
          value={type}
          onChange={resetPage(setType)}
          className="sm:w-44"
        />
        <FilterSelect
          label="HTTP status"
          items={STATUS_ITEMS}
          value={status}
          onChange={resetPage(setStatus)}
        />
        <div className="sm:ml-auto">
          <ExportButton path={`/projects/${projectId}/pages/export`} />
        </div>
      </div>

      {pages.isPending ? (
        <LoadingRows rows={6} />
      ) : pages.isError ? (
        <ErrorState error={pages.error} onRetry={() => void pages.refetch()} />
      ) : pages.data.total === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileSearchIcon />
            </EmptyMedia>
            <EmptyTitle>
              {q || type !== ALL || status !== ALL
                ? 'No pages match these filters'
                : 'No pages yet'}
            </EmptyTitle>
            <EmptyDescription>
              Pages appear here after an audit crawls the storefront.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {pages.data.total} pages from the latest crawl
          </p>
          <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Page</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Depth</TableHead>
                  <TableHead>Indexable</TableHead>
                  <TableHead className="text-right">Time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pages.data.items.map((item) => (
                  <TableRow
                    key={item.id}
                    className="cursor-pointer"
                    onClick={() => setSelected(item.id)}
                  >
                    <TableCell className="max-w-md">
                      <button
                        type="button"
                        className="block w-full truncate text-left font-medium"
                        onClick={() => setSelected(item.id)}
                      >
                        {pathOf(item.url)}
                      </button>
                      <span className="block truncate text-xs text-muted-foreground">
                        {item.title ?? item.error ?? ''}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{PAGE_TYPE_LABELS[item.pageType]}</Badge>
                      {item.discoveredVia === 'SITEMAP' ? (
                        <Badge variant="secondary" className="ml-1">
                          sitemap only
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Badge className={statusTone(item.httpStatus)}>
                        {item.httpStatus ?? 'No response'}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{item.depth}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {item.isIndexable ? 'Yes' : 'No'}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums text-muted-foreground">
                      {item.responseTimeMs !== null ? `${item.responseTimeMs} ms` : '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pager page={page} pageSize={PAGE_SIZE} total={pages.data.total} onPage={setPage} />
        </>
      )}
      <PageDetailSheet projectId={projectId} pageId={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
