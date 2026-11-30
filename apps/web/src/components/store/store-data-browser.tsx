'use client';

import { PRODUCT_STATUSES, type StoreDataCounts } from '@qa/core';
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { type StoreListKind, useStoreList, useStoreLocations } from '@/lib/api/store';
import { formatRelative } from '@/lib/format';

const PAGE_SIZE = 25;
const ALL = 'all';

function Pager({
  page,
  total,
  onPage,
}: {
  page: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages <= 1) {
    return null;
  }
  return (
    <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
      <span>
        Page {page} of {pages}
      </span>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label="Previous page"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        <ChevronLeftIcon />
      </Button>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label="Next page"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
      >
        <ChevronRightIcon />
      </Button>
    </div>
  );
}

function SearchBox({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <div className="relative sm:w-72">
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        aria-label={label}
        placeholder="Search title or handle"
        className="pl-8"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function useListState() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useDeferredValue(search.trim());
  return {
    search,
    setSearch: (value: string) => {
      setSearch(value);
      setPage(1);
    },
    page,
    setPage,
    q,
  };
}

const STATUS_ITEMS = [
  { value: ALL, label: 'All statuses' },
  ...PRODUCT_STATUSES.map((status) => ({ value: status, label: status.toLowerCase() })),
];

function ProductsTab({ projectId }: { projectId: string }) {
  const list = useListState();
  const [status, setStatus] = useState<string>(ALL);
  const products = useStoreList(projectId, 'products', {
    page: list.page,
    pageSize: PAGE_SIZE,
    ...(list.q ? { q: list.q } : {}),
    ...(status !== ALL ? { status } : {}),
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <SearchBox value={list.search} onChange={list.setSearch} label="Search products" />
        <Select
          items={STATUS_ITEMS}
          value={status}
          onValueChange={(value) => {
            if (value) {
              setStatus(value);
              list.setPage(1);
            }
          }}
        >
          <SelectTrigger className="w-full sm:w-40" aria-label="Product status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_ITEMS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {products.isPending ? (
        <LoadingRows rows={5} />
      ) : products.isError ? (
        <ErrorState error={products.error} onRetry={() => void products.refetch()} />
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Variants</TableHead>
                  <TableHead className="text-right">Images</TableHead>
                  <TableHead className="text-right">Inventory</TableHead>
                  <TableHead>Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {products.data.items.map((product) => (
                  <TableRow key={product.id}>
                    <TableCell className="max-w-sm">
                      <span className="block truncate font-medium">{product.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {product.handle}
                        {product.vendor ? ` · ${product.vendor}` : ''}
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge variant={product.status === 'ACTIVE' ? 'secondary' : 'outline'}>
                        {product.status.toLowerCase()}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {product.variantCount}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{product.mediaCount}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {product.totalInventory ?? '—'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {formatRelative(product.updatedAt)}
                    </TableCell>
                  </TableRow>
                ))}
                {products.data.items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground">
                      No products match.
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
          <Pager page={list.page} total={products.data.total} onPage={list.setPage} />
        </>
      )}
    </div>
  );
}

function SimpleTab({
  projectId,
  kind,
  columns,
}: {
  projectId: string;
  kind: Exclude<StoreListKind, 'products'>;
  columns: {
    header: string;
    cell: (item: Record<string, unknown>) => React.ReactNode;
    align?: 'right';
  }[];
}) {
  const list = useListState();
  const items = useStoreList(projectId, kind, {
    page: list.page,
    pageSize: PAGE_SIZE,
    ...(list.q ? { q: list.q } : {}),
  });
  return (
    <div className="space-y-3">
      <SearchBox value={list.search} onChange={list.setSearch} label={`Search ${kind}`} />
      {items.isPending ? (
        <LoadingRows rows={4} />
      ) : items.isError ? (
        <ErrorState error={items.error} onRetry={() => void items.refetch()} />
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
            <Table>
              <TableHeader>
                <TableRow>
                  {columns.map((column) => (
                    <TableHead
                      key={column.header}
                      className={column.align === 'right' ? 'text-right' : undefined}
                    >
                      {column.header}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {(items.data.items as unknown as Record<string, unknown>[]).map((item) => (
                  <TableRow key={String(item.id)}>
                    {columns.map((column) => (
                      <TableCell
                        key={column.header}
                        className={column.align === 'right' ? 'text-right tabular-nums' : undefined}
                      >
                        {column.cell(item)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
                {items.data.items.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={columns.length}
                      className="text-center text-muted-foreground"
                    >
                      Nothing here yet.
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
          <Pager page={list.page} total={items.data.total} onPage={list.setPage} />
        </>
      )}
    </div>
  );
}

const titleCell = (item: Record<string, unknown>) => (
  <>
    <span className="block truncate font-medium">{String(item.title)}</span>
    <span className="block truncate text-xs text-muted-foreground">{String(item.handle)}</span>
  </>
);
const publishedCell = (item: Record<string, unknown>) => (
  <Badge variant={item.isPublished ? 'secondary' : 'outline'}>
    {item.isPublished ? 'published' : 'hidden'}
  </Badge>
);
const updatedCell = (item: Record<string, unknown>) => (
  <span className="whitespace-nowrap text-muted-foreground">
    {formatRelative(String(item.updatedAt))}
  </span>
);

function LocationsTab({ projectId }: { projectId: string }) {
  const locations = useStoreLocations(projectId);
  if (locations.isPending) {
    return <LoadingRows rows={3} />;
  }
  if (locations.isError) {
    return <ErrorState error={locations.error} onRetry={() => void locations.refetch()} />;
  }
  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Location</TableHead>
            <TableHead>Place</TableHead>
            <TableHead>Online orders</TableHead>
            <TableHead className="text-right">Inventory rows</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {locations.data.map((location) => (
            <TableRow key={location.id}>
              <TableCell className="font-medium">
                {location.name}
                {location.isActive ? null : (
                  <Badge variant="outline" className="ml-2">
                    inactive
                  </Badge>
                )}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {[location.city, location.countryCode].filter(Boolean).join(', ') || '—'}
              </TableCell>
              <TableCell>{location.fulfillsOnlineOrders ? 'Yes' : 'No'}</TableCell>
              <TableCell className="text-right tabular-nums">
                {location.inventoryLevelCount}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** What the last sync saw: products, collections, blog articles, pages and locations. */
export function StoreDataBrowser({
  projectId,
  counts,
}: {
  projectId: string;
  counts: StoreDataCounts;
}) {
  return (
    <Tabs defaultValue="products">
      <TabsList
        variant="line"
        className="w-full justify-start overflow-x-auto [scrollbar-width:none]"
      >
        <TabsTrigger value="products">Products · {counts.products}</TabsTrigger>
        <TabsTrigger value="collections">Collections · {counts.collections}</TabsTrigger>
        <TabsTrigger value="articles">Articles · {counts.articles}</TabsTrigger>
        <TabsTrigger value="pages">Pages · {counts.pages}</TabsTrigger>
        <TabsTrigger value="locations">Locations · {counts.locations}</TabsTrigger>
      </TabsList>
      <TabsContent value="products" className="pt-4">
        <ProductsTab projectId={projectId} />
      </TabsContent>
      <TabsContent value="collections" className="pt-4">
        <SimpleTab
          projectId={projectId}
          kind="collections"
          columns={[
            { header: 'Collection', cell: titleCell },
            {
              header: 'Type',
              cell: (item) => (
                <Badge variant="outline">{String(item.collectionType).toLowerCase()}</Badge>
              ),
            },
            { header: 'Products', cell: (item) => String(item.productCount), align: 'right' },
            { header: 'Updated', cell: updatedCell },
          ]}
        />
      </TabsContent>
      <TabsContent value="articles" className="pt-4">
        <SimpleTab
          projectId={projectId}
          kind="articles"
          columns={[
            { header: 'Article', cell: titleCell },
            { header: 'Blog', cell: (item) => String(item.blogTitle) },
            { header: 'Status', cell: publishedCell },
            { header: 'Updated', cell: updatedCell },
          ]}
        />
      </TabsContent>
      <TabsContent value="pages" className="pt-4">
        <SimpleTab
          projectId={projectId}
          kind="pages"
          columns={[
            { header: 'Page', cell: titleCell },
            { header: 'Status', cell: publishedCell },
            { header: 'Updated', cell: updatedCell },
          ]}
        />
      </TabsContent>
      <TabsContent value="locations" className="pt-4">
        <LocationsTab projectId={projectId} />
      </TabsContent>
    </Tabs>
  );
}
