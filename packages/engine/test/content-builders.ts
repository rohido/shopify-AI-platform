import type { StoreInventoryLevel, StoreMedia } from '@qa/core';
import type {
  AuditArticle,
  AuditCollection,
  AuditLocation,
  AuditProduct,
  AuditVariant,
  HtmlFacts,
  Rule,
  StoreAuditInput,
} from '../src/index.js';
import { runRules } from '../src/index.js';

/**
 * Builders for a healthy store: every content rule passes on `storeInput()` unless a test
 * changes something, so each test shows exactly the defect it is about.
 */

const LOREM =
  'Soft organic cotton shirt with a relaxed fit, reinforced seams and a breathable weave that keeps you cool on warm days. Machine washable, pre-shrunk and dyed with low-impact colours for everyday comfort that lasts season after season.';

let seq = 0;
const next = () => {
  seq += 1;
  return seq;
};
const gid = (type: string, id: number | string) => `gid://shopify/${type}/${id}`;

/** A unique, valid EAN-13 for builder variants. */
function ean13(n: number): string {
  const body = `200${String(n).padStart(9, '0')}`;
  const sum = [...body]
    .reverse()
    .reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 3 : 1), 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}
const ONLINE_STORE = {
  channelId: gid('Publication', 1),
  channelName: 'Online Store',
  isPublished: true,
  publishDate: '2026-01-01T00:00:00Z',
};
export const LOCATION_ID = gid('Location', 1);
export const COLLECTION_ID = gid('Collection', 1);

export function html(text: string, extra: Partial<HtmlFacts> = {}): HtmlFacts {
  const collapsed = text.trim().replace(/\s+/g, ' ');
  return {
    text: collapsed,
    wordCount: collapsed === '' ? 0 : collapsed.split(' ').length,
    headings: [],
    images: [],
    links: [],
    ...extra,
  };
}

export function variant(overrides: Partial<AuditVariant> = {}): AuditVariant {
  const n = next();
  return {
    externalId: gid('ProductVariant', n),
    productExternalId: '',
    title: 'Default Title',
    sku: `SKU-${n}`,
    barcode: ean13(n),
    price: '25.00',
    compareAtPrice: null,
    taxable: true,
    inventoryPolicy: 'DENY',
    inventoryQuantity: 10,
    position: 1,
    options: [{ name: 'Title', value: 'Default Title' }],
    inventoryItemId: gid('InventoryItem', n),
    inventoryTracked: true,
    requiresShipping: true,
    adminUrl: null,
    ...overrides,
  };
}

export function image(overrides: Partial<StoreMedia> = {}): StoreMedia {
  const n = next();
  return {
    externalId: gid('MediaImage', n),
    productExternalId: '',
    mediaType: 'IMAGE',
    alt: 'Front view',
    status: 'READY',
    url: `https://cdn.example.com/files/image-${n}.jpg`,
    width: 2048,
    height: 2048,
    position: 1,
    ...overrides,
  };
}

export function product(overrides: Partial<AuditProduct> = {}): AuditProduct {
  const n = next();
  const id = overrides.externalId ?? gid('Product', n);
  const variants = (overrides.variants ?? [variant()]).map((item) => ({
    ...item,
    productExternalId: id,
  }));
  return {
    externalId: id,
    title: `Organic Shirt ${n}`,
    handle: `organic-shirt-${n}`,
    description: html(`${LOREM} Edition ${n}.`),
    vendor: 'Acme',
    productType: 'Shirts',
    category: 'Apparel & Accessories > Clothing > Shirts',
    status: 'ACTIVE',
    isGiftCard: false,
    tags: ['cotton'],
    publishedAt: '2026-01-01T00:00:00Z',
    onlineStoreUrl: `https://demo-store.com/products/organic-shirt-${n}`,
    seoTitle: `Organic Shirt ${n}`,
    seoDescription: 'Soft organic cotton shirt.',
    totalInventory: 10,
    tracksInventory: true,
    hasOnlyDefaultVariant: variants.length === 1,
    templateSuffix: null,
    featuredMediaId: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    publications: [ONLINE_STORE],
    metafields: [],
    adminUrl: `https://admin.shopify.com/store/demo/products/${n}`,
    media: [image({ productExternalId: id })],
    collectionIds: [COLLECTION_ID],
    ...overrides,
    variants,
  };
}

/** A product with variants built from option values, e.g. sizes. */
export function productWithVariants(
  values: string[],
  overrides: Partial<AuditProduct> = {},
  variantOverrides: (index: number) => Partial<AuditVariant> = () => ({}),
): AuditProduct {
  return product({
    ...overrides,
    hasOnlyDefaultVariant: false,
    variants: values.map((value, index) =>
      variant({
        title: value,
        position: index + 1,
        options: [{ name: 'Size', value }],
        ...variantOverrides(index),
      }),
    ),
  });
}

export function location(overrides: Partial<AuditLocation> = {}): AuditLocation {
  return {
    externalId: LOCATION_ID,
    name: 'Warehouse',
    isActive: true,
    fulfillsOnlineOrders: true,
    countryCode: 'US',
    city: 'Austin',
    adminUrl: null,
    ...overrides,
  };
}

export function level(
  item: AuditVariant,
  quantities: StoreInventoryLevel['quantities'],
  locationId = LOCATION_ID,
): StoreInventoryLevel {
  return {
    externalId: `gid://shopify/InventoryLevel/${item.inventoryItemId}-${locationId}`,
    inventoryItemId: item.inventoryItemId ?? '',
    locationExternalId: locationId,
    sku: item.sku,
    tracked: item.inventoryTracked,
    quantities,
  };
}

export function collection(overrides: Partial<AuditCollection> = {}): AuditCollection {
  const n = next();
  return {
    externalId: gid('Collection', `c${n}`),
    title: `Collection ${n}`,
    handle: `collection-${n}`,
    description: html('Everyday essentials made from organic cotton.'),
    sortOrder: 'BEST_SELLING',
    templateSuffix: null,
    seoTitle: `Collection ${n}`,
    seoDescription: 'Organic cotton essentials.',
    updatedAt: '2026-01-01T00:00:00Z',
    imageUrl: `https://cdn.example.com/files/collection-${n}.jpg`,
    imageAlt: 'Collection banner',
    imageWidth: 2400,
    imageHeight: 1200,
    collectionType: 'MANUAL',
    rules: null,
    productExternalIds: [],
    publications: [ONLINE_STORE],
    sources: null,
    adminUrl: null,
    ...overrides,
  };
}

const ARTICLE_TEXT = Array.from({ length: 40 }, () => LOREM).join(' ');

export function article(overrides: Partial<AuditArticle> = {}): AuditArticle {
  const n = next();
  return {
    externalId: gid('Article', n),
    blogExternalId: gid('Blog', 1),
    title: `How to care for organic cotton ${n}`,
    handle: `care-guide-${n}`,
    // A healthy article links readers on to something they can buy (P8-03).
    body: html(ARTICLE_TEXT, {
      headings: [{ level: 2, text: 'Washing' }],
      links: [{ href: '/collections/essentials', text: 'Shop the essentials' }],
    }),
    summary: 'Keep your organic cotton soft for years.',
    author: 'Alex',
    isPublished: true,
    publishedAt: '2026-02-01T00:00:00Z',
    updatedAt: '2026-02-01T00:00:00Z',
    tags: [],
    imageUrl: `https://cdn.example.com/files/article-${n}.jpg`,
    imageAlt: 'Folded shirts',
    imageWidth: 1600,
    imageHeight: 900,
    seoTitle: 'Organic cotton care guide',
    seoDescription: 'Wash, dry and store organic cotton the right way.',
    adminUrl: null,
    blogTitle: 'Journal',
    blogHandle: 'journal',
    ...overrides,
  };
}

/** A healthy store around `products`: stocked at one fulfilling location, all in one collection. */
export function storeInput(overrides: Partial<StoreAuditInput> = {}): StoreAuditInput {
  const products = overrides.products ?? [product(), product()];
  const levels =
    overrides.inventoryLevels ??
    products.flatMap((item) =>
      item.variants
        .filter((entry) => entry.inventoryTracked)
        .map((entry) => level(entry, { available: 10, on_hand: 10, committed: 0, incoming: 0 })),
    );
  return {
    source: 'Shopify Admin API',
    storeHosts: ['demo-store.com', 'demo.myshopify.com'],
    locations: [location()],
    collections: [
      collection({
        externalId: COLLECTION_ID,
        handle: 'essentials',
        productExternalIds: products.map((item) => item.externalId),
      }),
    ],
    blogs: [{ externalId: gid('Blog', 1), title: 'Journal', handle: 'journal' }],
    articles: [],
    imageBytes: {},
    imageSignals: {},
    snapshotAt: '2026-11-30T10:00:00.000Z',
    now: '2026-11-30T10:00:00.000Z',
    ...overrides,
    products,
    inventoryLevels: levels,
  };
}

/** Runs one rule and returns its execution + findings with effective severity. */
export function runContent(
  rule: Rule<StoreAuditInput>,
  data: StoreAuditInput,
  options?: Record<string, unknown>,
) {
  const result = runRules([rule], data, options ? { [rule.id]: { enabled: true, options } } : {});
  const execution = result.executions[0];
  return {
    execution,
    findings: result.findings.map((item) => ({
      ...item.finding,
      severity: item.severity,
      findingType: item.finding.findingType ?? item.rule.findingType,
    })),
  };
}
