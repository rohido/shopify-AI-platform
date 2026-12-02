import type {
  StoreArticle,
  StoreBlog,
  StoreCollection,
  StoreDataCounts,
  StoreInventoryLevel,
  StoreLocation,
  StoreMenu,
  StorePage,
} from '@qa/core';
import type { AdminClient } from './admin-client.js';
import {
  type BulkGroup,
  type BulkRunOptions,
  groupBulkLines,
  readJsonl,
  runBulkQuery,
} from './bulk.js';
import { ShopifyApiError } from './errors.js';
import {
  locationsPageSchema,
  type MappedProduct,
  type MapResult,
  mapBlogGroup,
  mapCollectionGroup,
  mapInventoryGroup,
  mapLocation,
  mapMenu,
  mapPageGroup,
  mapProductGroup,
  menusPageSchema,
} from './mappers.js';
import {
  blogsBulkQuery,
  collectionsBulkQuery,
  inventoryBulkQuery,
  LOCATIONS_QUERY,
  MENUS_QUERY,
  pagesBulkQuery,
  productsBulkQuery,
} from './queries.js';
import type { ShopifyTransport } from './transport.js';

/** Receives normalized entities in batches, so the caller persists incrementally (flat memory). */
export interface StoreSyncSink {
  locations(items: StoreLocation[]): Promise<void>;
  products(items: MappedProduct[]): Promise<void>;
  inventoryLevels(items: StoreInventoryLevel[]): Promise<void>;
  collections(items: StoreCollection[]): Promise<void>;
  blogs(items: { blog: StoreBlog; articles: StoreArticle[] }[]): Promise<void>;
  pages(items: StorePage[]): Promise<void>;
  menus(items: StoreMenu[]): Promise<void>;
}

export interface StoreSyncOptions extends BulkRunOptions {
  /** ISO time: only entities updated after it (products, inventory levels, collections). Omit for a full sync. */
  updatedSince?: string;
  batchSize?: number;
  onProgress?: (stage: StoreSyncStage, counts: StoreDataCounts) => void;
}

export type StoreSyncStage =
  | 'locations'
  | 'products'
  | 'inventory'
  | 'collections'
  | 'blogs'
  | 'pages'
  | 'menus';

export interface StoreSyncResult {
  counts: StoreDataCounts;
  /** Lines that failed validation and were left out (surfaced on the sync run). */
  skipped: number;
  /** Optional data the store didn't give us (e.g. menus without the navigation scope). */
  warnings: string[];
}

export const emptyStoreCounts = (): StoreDataCounts => ({
  products: 0,
  variants: 0,
  media: 0,
  inventoryLevels: 0,
  locations: 0,
  collections: 0,
  blogs: 0,
  articles: 0,
  pages: 0,
});

/**
 * Pulls a store's catalogue and content through bulk operations (P3-05): locations, products
 * (variants, media, metafields, publications), inventory levels × locations, collections with
 * memberships, blogs with articles, pages, navigation menus. Blogs, pages and menus are always read
 * in full (small); the rest honour `updatedSince` for incremental syncs.
 */
export async function syncStore(
  client: AdminClient,
  transport: ShopifyTransport,
  sink: StoreSyncSink,
  options: StoreSyncOptions = {},
): Promise<StoreSyncResult> {
  const counts = emptyStoreCounts();
  const warnings: string[] = [];
  let skipped = 0;
  const batchSize = options.batchSize ?? 100;
  const progress = (stage: StoreSyncStage) => options.onProgress?.(stage, { ...counts });

  await syncLocations(client, sink, counts, options);
  progress('locations');

  const exportGroups = async <T>(
    query: string,
    map: (group: BulkGroup) => MapResult<T>,
    write: (items: T[]) => Promise<void>,
    count: (item: T) => void,
    stage: StoreSyncStage,
  ) => {
    const url = await runBulkQuery(client, query, options);
    if (url) {
      let batch: T[] = [];
      for await (const group of groupBulkLines(readJsonl(transport, url, options.signal))) {
        const mapped = map(group);
        skipped += mapped.skipped;
        if (mapped.value !== null) {
          batch.push(mapped.value);
          count(mapped.value);
        }
        if (batch.length >= batchSize) {
          await write(batch);
          batch = [];
        }
      }
      if (batch.length > 0) {
        await write(batch);
      }
    }
    progress(stage);
  };

  await exportGroups(
    productsBulkQuery(options.updatedSince),
    mapProductGroup,
    (items) => sink.products(items),
    (item) => {
      counts.products += 1;
      counts.variants += item.variants.length;
      counts.media += item.media.length;
    },
    'products',
  );
  await exportGroups(
    inventoryBulkQuery(options.updatedSince),
    mapInventoryGroup,
    (items) => sink.inventoryLevels(items.flat()),
    (levels) => {
      counts.inventoryLevels += levels.length;
    },
    'inventory',
  );
  await exportGroups(
    collectionsBulkQuery(options.updatedSince),
    mapCollectionGroup,
    (items) => sink.collections(items),
    () => {
      counts.collections += 1;
    },
    'collections',
  );
  await exportGroups(
    blogsBulkQuery(),
    mapBlogGroup,
    (items) => sink.blogs(items),
    (item) => {
      counts.blogs += 1;
      counts.articles += item.articles.length;
    },
    'blogs',
  );
  await exportGroups(
    pagesBulkQuery(),
    mapPageGroup,
    (items) => sink.pages(items),
    () => {
      counts.pages += 1;
    },
    'pages',
  );
  if (!(await syncMenus(client, sink, options))) {
    warnings.push(
      'Navigation menus were not synced: the connection lacks the read_online_store_navigation scope',
    );
  }
  progress('menus');
  return { counts, skipped, warnings };
}

/** False when the token may not read navigation (older connections): menus are optional data. */
async function syncMenus(
  client: AdminClient,
  sink: StoreSyncSink,
  options: StoreSyncOptions,
): Promise<boolean> {
  let cursor: string | null = null;
  const menus: StoreMenu[] = [];
  try {
    do {
      const response: unknown = await client.request(
        MENUS_QUERY,
        { cursor },
        options.signal ? { signal: options.signal } : {},
      );
      const page = menusPageSchema.parse(response).menus;
      menus.push(...page.nodes.map(mapMenu).filter((menu): menu is StoreMenu => menu !== null));
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor);
  } catch (error) {
    if (error instanceof ShopifyApiError && error.code === 'ACCESS_DENIED') {
      return false;
    }
    throw error;
  }
  if (menus.length > 0) {
    await sink.menus(menus);
  }
  return true;
}

async function syncLocations(
  client: AdminClient,
  sink: StoreSyncSink,
  counts: StoreDataCounts,
  options: StoreSyncOptions,
): Promise<void> {
  let cursor: string | null = null;
  do {
    const response: unknown = await client.request(
      LOCATIONS_QUERY,
      { cursor },
      options.signal ? { signal: options.signal } : {},
    );
    const page = locationsPageSchema.parse(response).locations;
    const locations = page.nodes
      .map(mapLocation)
      .filter((location: StoreLocation | null): location is StoreLocation => location !== null);
    counts.locations += locations.length;
    if (locations.length > 0) {
      await sink.locations(locations);
    }
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
}
