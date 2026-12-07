import { describe, expect, it } from 'vitest';
import {
  channelNameOf,
  gidType,
  groupBulkLines,
  mapCollectionGroup,
  mapCollectionSources,
  mapInventoryGroup,
  mapProductGroup,
} from '../src/index.js';

async function* lines(items: unknown[]) {
  yield* items;
}

const product = {
  id: 'gid://shopify/Product/1',
  title: 'Tee',
  handle: 'tee',
  descriptionHtml: '<p>x</p>',
  status: 'ACTIVE',
  tags: [],
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  tracksInventory: true,
  hasOnlyDefaultVariant: true,
  seo: { title: null, description: null },
};

describe('bulk grouping and mapping', () => {
  it('groups children under the parent line that precedes them', async () => {
    const groups = [];
    for await (const group of groupBulkLines(
      lines([
        { id: 'gid://shopify/Product/1' },
        { id: 'gid://shopify/ProductVariant/11', __parentId: 'gid://shopify/Product/1' },
        { id: 'gid://shopify/Product/2' },
        'garbage',
        { id: 'gid://shopify/ProductVariant/21', __parentId: 'gid://shopify/Product/2' },
      ]),
    )) {
      groups.push(group);
    }
    expect(groups.map((g) => [g.parent.id, g.children.length])).toEqual([
      ['gid://shopify/Product/1', 1],
      ['gid://shopify/Product/2', 1],
    ]);
  });

  it('skips and counts lines that fail validation instead of importing half a record', () => {
    const result = mapProductGroup({
      parent: product,
      children: [
        {
          id: 'gid://shopify/ProductVariant/11',
          title: 'Default',
          price: '10.00',
          taxable: true,
          inventoryPolicy: 'DENY',
          position: 1,
          __parentId: product.id,
        },
        {
          id: 'gid://shopify/ProductVariant/12',
          title: 'Broken',
          inventoryPolicy: 'SOMETIMES',
          __parentId: product.id,
        },
      ],
    });
    expect(result.skipped).toBe(1);
    expect(result.value?.variants.map((v) => v.externalId)).toEqual([
      'gid://shopify/ProductVariant/11',
    ]);
    expect(mapProductGroup({ parent: { ...product, status: 'HIDDEN' }, children: [] })).toEqual({
      value: null,
      skipped: 1,
    });
  });

  it('keeps only known inventory quantity names and classifies collections', () => {
    const inventory = mapInventoryGroup({
      parent: { id: 'gid://shopify/InventoryItem/1', sku: 'A', tracked: true },
      children: [
        {
          id: 'gid://shopify/InventoryLevel/1',
          location: { id: 'gid://shopify/Location/1' },
          quantities: [
            { name: 'available', quantity: 4 },
            { name: 'reserved', quantity: 9 },
          ],
          __parentId: 'gid://shopify/InventoryItem/1',
        },
      ],
    });
    expect(inventory.value?.[0]?.quantities).toEqual({ available: 4 });
    const manual = mapCollectionGroup({
      parent: {
        id: 'gid://shopify/Collection/1',
        title: 'A',
        handle: 'a',
        updatedAt: '2026-11-01T00:00:00Z',
        ruleSet: null,
      },
      children: [{ id: 'gid://shopify/Product/9', __parentId: 'gid://shopify/Collection/1' }],
    });
    expect(manual.value).toMatchObject({
      collectionType: 'MANUAL',
      productExternalIds: ['gid://shopify/Product/9'],
    });
    expect(gidType('gid://shopify/MediaImage/5')).toBe('MediaImage');
    expect(gidType(42)).toBeNull();
  });

  it('maps collection sources, keeping condition types it does not model as unknown', () => {
    const none = { pageInfo: { hasNextPage: false }, nodes: [] };
    const mapped = mapCollectionSources({
      id: 'gid://shopify/Collection/9',
      sources: [
        {
          __typename: 'CollectionConditionsSource',
          id: 'gid://shopify/CollectionSource/1',
          targetType: 'VARIANTS',
          inclusion: {
            matchType: 'ANY',
            conditions: [
              {
                __typename: 'CollectionSourceInclusionConditionVariantPrice',
                priceRelation: 'GREATER_THAN',
                price: { amount: '20.0', currencyCode: 'USD' },
              },
              {
                __typename: 'CollectionSourceInclusionConditionVariantInventory',
                inventoryRelation: 'LESS_THAN',
                quantity: 3,
              },
              { __typename: 'CollectionSourceInclusionConditionMetafieldBoolean' },
            ],
            selections: {
              pageInfo: { hasNextPage: true },
              nodes: [{ product: { id: 'gid://shopify/Product/1' }, variantIds: null }],
            },
          },
          exclusion: {
            matchType: null,
            conditions: [
              {
                __typename: 'CollectionSourceExclusionConditionProductVendor',
                vendorRelation: 'EQUALS',
                values: ['Acme'],
                matchType: 'ANY',
              },
              {
                __typename: 'CollectionSourceExclusionConditionCollection',
                collections: [{ id: 'gid://shopify/Collection/4' }],
              },
            ],
            selections: none,
          },
        },
        {
          __typename: 'CollectionSubCollectionsSource',
          id: 'gid://shopify/CollectionSource/2',
          collections: [{ id: 'gid://shopify/Collection/5' }],
        },
        { __typename: 'CollectionStorefrontSlotSource', id: 'gid://shopify/CollectionSource/3' },
      ],
    });
    expect(mapped?.collectionExternalId).toBe('gid://shopify/Collection/9');
    expect(mapped?.sources).toEqual([
      {
        kind: 'CONDITIONS',
        externalId: 'gid://shopify/CollectionSource/1',
        targetsVariants: true,
        matchType: 'ANY',
        conditions: [
          {
            field: 'VARIANT_PRICE',
            platformType: 'VariantPrice',
            relation: 'GREATER_THAN',
            values: ['20.0'],
            matchType: 'ANY',
          },
          {
            field: 'VARIANT_INVENTORY',
            platformType: 'VariantInventory',
            relation: 'LESS_THAN',
            values: ['3'],
            matchType: 'ANY',
          },
          {
            field: null,
            platformType: 'MetafieldBoolean',
            relation: null,
            values: [],
            matchType: 'ANY',
          },
        ],
        includedProductIds: ['gid://shopify/Product/1'],
        exclusion: {
          matchType: 'ANY',
          conditions: [
            {
              field: 'PRODUCT_VENDOR',
              platformType: 'ProductVendor',
              relation: 'EQUALS',
              values: ['Acme'],
              matchType: 'ANY',
            },
          ],
          collectionIds: ['gid://shopify/Collection/4'],
          productIds: [],
        },
        // More manual selections than were read: the evaluator must not trust the lists.
        selectionsComplete: false,
      },
      {
        kind: 'SUB_COLLECTIONS',
        externalId: 'gid://shopify/CollectionSource/2',
        collectionIds: ['gid://shopify/Collection/5'],
      },
      {
        kind: 'UNKNOWN',
        externalId: 'gid://shopify/CollectionSource/3',
        platformType: 'CollectionStorefrontSlotSource',
      },
    ]);
    expect(mapCollectionSources({ id: 'x' })).toBeNull();
  });
});

describe('publication channels', () => {
  it('names the channel of app catalogs the way merchants know it', () => {
    // As API 2026-10 titles the Online Store catalog on a real store.
    expect(channelNameOf('Channel Catalog 191107629210 for Online Store')).toBe('Online Store');
    expect(channelNameOf('Channel Catalog 42 for Point of Sale')).toBe('Point of Sale');
    expect(channelNameOf('Online Store')).toBe('Online Store');
    expect(channelNameOf('  ')).toBeNull();
    expect(channelNameOf(null)).toBeNull();
  });
});
