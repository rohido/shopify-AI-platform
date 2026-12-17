import type {
  CollectionSource,
  StoreArticle,
  StoreBlog,
  StoreCollection,
  StoreInventoryLevel,
  StoreLocation,
  StoreMenu,
  StorePage,
} from '@qa/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AdminClient,
  clientCredentialsToken,
  createAdminClient,
  ensureWebhookSubscriptions,
  type MappedProduct,
  mapShopInfo,
  SHOP_INFO_QUERY,
  SHOPIFY_SCOPES,
  ShopifyAuthError,
  type ShopifyTransport,
  type StoreSyncSink,
  shopInfoResponseSchema,
  syncStore,
} from '../src/index.js';
import { mockStore, SHOP } from './helpers.js';

function memorySink() {
  const data = {
    locations: [] as StoreLocation[],
    products: [] as MappedProduct[],
    inventoryLevels: [] as StoreInventoryLevel[],
    collections: [] as StoreCollection[],
    blogs: [] as { blog: StoreBlog; articles: StoreArticle[] }[],
    pages: [] as StorePage[],
    menus: [] as StoreMenu[],
    collectionSources: [] as { collectionExternalId: string; sources: CollectionSource[] }[],
    batches: 0,
  };
  const push =
    <T>(target: T[]) =>
    async (items: T[]) => {
      data.batches += 1;
      target.push(...items);
    };
  const sink: StoreSyncSink = {
    locations: push(data.locations),
    products: push(data.products),
    inventoryLevels: push(data.inventoryLevels),
    collections: push(data.collections),
    blogs: push(data.blogs),
    pages: push(data.pages),
    menus: push(data.menus),
    collectionSources: push(data.collectionSources),
  };
  return { sink, data };
}

const fastBulk = { pollIntervalMs: 1, sleep: async () => {} };

async function connectedClient(
  transport: ShopifyTransport,
  app: { clientId: string; clientSecret: string },
) {
  let token = (await clientCredentialsToken(transport, SHOP, app)).accessToken;
  const mints: boolean[] = [];
  const client: AdminClient = createAdminClient({
    transport,
    shop: SHOP,
    sleep: async () => {},
    accessToken: async (options) => {
      mints.push(options?.forceNew ?? false);
      if (options?.forceNew) {
        token = (await clientCredentialsToken(transport, SHOP, app)).accessToken;
      }
      return token;
    },
  });
  return { client, mints };
}

describe('store sync against the mock Shopify', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it('reads shop info and every entity type with exact counts and mapped details', async () => {
    const store = await mockStore();
    close = store.close;
    const { client } = await connectedClient(store.transport, store.mock);

    const info = mapShopInfo(shopInfoResponseSchema.parse(await client.request(SHOP_INFO_QUERY)));
    expect(info.shop).toMatchObject({
      name: 'Demo Store',
      platformDomain: SHOP,
      primaryDomain: 'demo-store.com',
      currencyCode: 'USD',
    });
    expect(info.scopes).toContain('read_publications');

    const { sink, data } = memorySink();
    const result = await syncStore(client, store.transport, sink, { ...fastBulk, batchSize: 5 });
    expect(result).toEqual({
      skipped: 0,
      warnings: [],
      counts: {
        locations: 3,
        products: 14,
        variants: 21,
        media: 14,
        // Product 14's two variants are at the fulfilment service only.
        inventoryLevels: 40,
        collections: 3,
        blogs: 1,
        articles: 3,
        pages: 2,
      },
    });
    expect(data.batches).toBeGreaterThan(6);
    // Shopify leaves out the places of fulfilment services unless it is asked for them.
    expect(data.locations.map((place) => place.name)).toContain('Partner fulfilment centre');

    const product = (n: number) =>
      data.products.find((p) => p.product.handle === `demo-product-${n}`);
    expect(product(3)?.product.descriptionHtml).toBe('');
    expect(product(4)?.media).toEqual([]);
    expect(product(5)?.variants[0]?.price).toBe('0.00');
    expect(product(8)?.product).toMatchObject({ status: 'DRAFT', publications: [] });
    expect(product(1)?.product.publications).toEqual([
      {
        channelId: 'gid://shopify/Publication/1',
        channelName: 'Online Store',
        isPublished: true,
        publishDate: expect.any(String),
      },
    ]);
    expect(product(1)?.product.metafields).toEqual([
      { namespace: 'custom', key: 'material', type: 'single_line_text_field', value: 'Cotton' },
    ]);
    expect(product(2)?.variants.map((v) => v.title)).toEqual(['Small', 'Large']);

    const negative = data.inventoryLevels.find((level) => (level.quantities.available ?? 0) < 0);
    expect(negative).toMatchObject({
      locationExternalId: 'gid://shopify/Location/2',
      quantities: { available: -3, on_hand: 0 },
    });

    const onSale = data.collections.find((c) => c.handle === 'on-sale');
    expect(onSale).toMatchObject({
      collectionType: 'SMART',
      rules: { appliedDisjunctively: false },
    });
    expect(onSale?.productExternalIds).toEqual([
      'gid://shopify/Product/3',
      'gid://shopify/Product/6',
      'gid://shopify/Product/9',
      'gid://shopify/Product/12',
    ]);
    expect(
      data.collections.find((c) => c.handle === 'empty-collection')?.productExternalIds,
    ).toEqual([]);
    expect(data.blogs[0]?.articles.map((a) => a.isPublished)).toEqual([true, true, false]);

    // Membership sources (P8-02): the smart collection's tag rule as a typed condition, the
    // manual collection's members as selections.
    const sourcesOf = (id: string) =>
      data.collectionSources.find((entry) => entry.collectionExternalId === id)?.sources;
    expect(sourcesOf('gid://shopify/Collection/2')).toEqual([
      {
        kind: 'CONDITIONS',
        externalId: 'gid://shopify/CollectionSource/2',
        targetsVariants: false,
        matchType: 'ALL',
        conditions: [
          {
            field: 'PRODUCT_TAG',
            platformType: 'ProductTag',
            relation: 'TAGGED_WITH',
            values: ['sale'],
            matchType: 'ANY',
          },
        ],
        includedProductIds: [],
        exclusion: { matchType: 'ANY', conditions: [], collectionIds: [], productIds: [] },
        selectionsComplete: true,
      },
    ]);
    const manual = sourcesOf('gid://shopify/Collection/1')?.[0];
    expect(manual?.kind === 'CONDITIONS' && manual.includedProductIds).toHaveLength(7);

    // Navigation (P8-01): nested items keep their order; record links keep the record's id.
    expect(data.menus.map((menu) => [menu.handle, menu.isDefault])).toEqual([
      ['main-menu', true],
      ['footer', true],
    ]);
    const featured = data.menus[0]?.items[1];
    expect(featured).toMatchObject({
      title: 'Featured',
      kind: 'COLLECTION',
      url: '/collections/featured',
      resourceExternalId: 'gid://shopify/Collection/1',
    });
    expect(featured?.items.map((item) => [item.title, item.kind, item.resourceExternalId])).toEqual(
      [
        ['Demo Product 1', 'PRODUCT', 'gid://shopify/Product/1'],
        ['Old favourite', 'PRODUCT', 'gid://shopify/Product/8'],
      ],
    );
    expect(data.menus[1]?.items.map((item) => [item.title, item.kind])).toEqual([
      ['Search', 'BUILT_IN'],
      ['News', 'BLOG'],
      ['Shipping', 'URL'],
    ]);
  });

  it('skips menus with a warning when the connection may not read navigation', async () => {
    const store = await mockStore({
      grantedScopes: SHOPIFY_SCOPES.filter((scope) => scope !== 'read_online_store_navigation'),
    });
    close = store.close;
    const { client } = await connectedClient(store.transport, store.mock);
    const { sink, data } = memorySink();
    const result = await syncStore(client, store.transport, sink, fastBulk);
    expect(result.warnings).toEqual([
      'Navigation menus were not synced: the connection lacks the read_online_store_navigation scope',
    ]);
    expect(data.menus).toEqual([]);
    expect(result.counts.products).toBe(14);
  });

  it('syncs only entities updated after the cursor', async () => {
    const store = await mockStore();
    close = store.close;
    const { client } = await connectedClient(store.transport, store.mock);
    const { sink, data } = memorySink();
    const result = await syncStore(client, store.transport, sink, {
      ...fastBulk,
      updatedSince: '2026-11-01T09:30:00.000Z',
    });
    expect(data.products.map((p) => p.product.handle)).toEqual([
      'demo-product-10',
      'demo-product-11',
      'demo-product-12',
      'demo-product-13',
      'demo-product-14',
    ]);
    // Inventory filters its levels, so only the levels of changed items come back.
    const changedItems = new Set(
      data.products.flatMap((p) => p.variants.map((v) => v.inventoryItemId)),
    );
    expect(data.inventoryLevels.length).toBeGreaterThan(0);
    expect(data.inventoryLevels.every((level) => changedItems.has(level.inventoryItemId))).toBe(
      true,
    );
    expect(result.skipped).toBe(0);
    expect(result.counts.pages).toBe(2); // pages and blogs are always read in full
  });

  it('waits out throttling and renews an expired token once', async () => {
    const store = await mockStore();
    close = store.close;
    const { client, mints } = await connectedClient(store.transport, store.mock);
    store.mock.throttleNext(2);
    await client.request(SHOP_INFO_QUERY);
    expect(store.mock.requests.filter((r) => r.kind === 'throttled')).toHaveLength(2);

    store.mock.expireAccessTokens();
    await client.request(SHOP_INFO_QUERY);
    expect(mints.at(-1)).toBe(true);

    store.mock.revokeAll();
    const error = await client.request(SHOP_INFO_QUERY).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ShopifyAuthError);
  });

  it('subscribes to sync webhooks idempotently', async () => {
    const store = await mockStore();
    close = store.close;
    const { client } = await connectedClient(store.transport, store.mock);
    const uri = 'https://app.example/api/v1/webhooks/shopify';
    expect(await ensureWebhookSubscriptions(client, uri)).toHaveLength(8);
    expect(await ensureWebhookSubscriptions(client, uri)).toEqual([]);
    expect(store.mock.webhookSubscriptions).toHaveLength(8);
  });
});
