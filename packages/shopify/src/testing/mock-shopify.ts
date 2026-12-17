import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SHOPIFY_API_VERSION, SHOPIFY_SCOPES } from '../api.js';

/**
 * A small stand-in for one Shopify store's Admin API, for tests and the local demo: OAuth token
 * endpoint (authorization code with expiring tokens, refresh rotation, client credentials), the
 * GraphQL endpoint (shop, locations, bulk operations, webhooks, throttling) and JSONL exports.
 * It serves plain HTTP; callers use `insecureHttp` + a connect override to reach it.
 */

export interface MockCatalogOptions {
  products?: number;
  locations?: number;
  collections?: number;
  articles?: number;
  pages?: number;
}

export type Line = Record<string, unknown>;

export interface MockEntity {
  updatedAt: string;
  lines: Line[];
}

export interface MockCatalog {
  shopName: string;
  locations: Line[];
  products: MockEntity[];
  inventoryItems: MockEntity[];
  collections: MockEntity[];
  blogs: MockEntity[];
  pages: MockEntity[];
  /** Navigation menus as the Admin API returns them (nested `items`). */
  menus: Line[];
  /**
   * Membership sources per collection id, as COLLECTION_SOURCES_QUERY returns them; collections
   * without an entry get sources derived from their members and legacy rule set.
   */
  collectionSources?: Record<string, Line[]>;
}

const gid = (type: string, id: number) => `gid://shopify/${type}/${id}`;
/**
 * The Online Store publication the way API 2026-10 shows it: products name its catalog after the
 * channel; collections get no catalog title at all (D-043).
 */
const ONLINE_STORE = {
  id: gid('Publication', 1),
  catalog: { title: 'Channel Catalog 1 for Online Store' },
};
const ONLINE_STORE_UNNAMED = { id: gid('Publication', 1), catalog: null };

/** Unique, complete product copy (≥ 30 words); product 2 states a wrong conversion (P8-05). */
const describe = (n: number): string =>
  `<p>Demo product ${n} is a soft, breathable piece made from organic cotton with reinforced seams. ` +
  'It keeps its shape after washing, layers easily under jackets and comes in relaxed sizing for everyday wear. ' +
  `Care: machine wash cold, tumble dry low and iron on the reverse side when needed.${n === 2 ? ' Length 70 cm (24 in).' : ''}</p>`;

/** Article 1: short, an extra H1, an image without alt, links to a draft product and a missing collection. */
const SHORT_ARTICLE =
  '<h1>Big news</h1><p>Short.</p><img src="https://cdn.example/news.jpg">' +
  '<p><a href="/products/demo-product-8">Old product</a> <a href="/collections/missing">Missing</a></p>';

const PARAGRAPH =
  'Cotton lasts for years when it is washed cold, dried gently and stored folded rather than hung. ' +
  'Turn garments inside out to protect the colour, skip the fabric softener and treat stains early with mild soap.';

/** A complete article: ≥ 300 words, H2 sections, an image with alt and a link to a live product. */
const longArticle = (n: number): string =>
  `<p>Article ${n} explains how to care for cotton.</p>` +
  Array.from({ length: 9 }, (_, i) => `<h2>Step ${i + 1}</h2><p>${PARAGRAPH}</p>`).join('') +
  '<p><img src="https://cdn.example/care.jpg" alt="Washing label"> ' +
  'Shop the <a href="/products/demo-product-1">demo product</a>.</p>';

/**
 * Every content finding the default catalogue must produce (P4-10): `[ruleId, entityKey]`, with
 * `*` for group findings (keyed by a hash). Clean controls (products 13–14, article 2, the
 * Featured and On Sale collections, menu items other than 4, 5 and 9) must produce none. Menu
 * item 9 links to a page the storefront lacks: only a crawl that reaches it can report it.
 */
export const MOCK_EXPECTED_CONTENT_FINDINGS: readonly (readonly [string, string])[] = [
  ['content.product.barcode_invalid', gid('ProductVariant', 101)],
  ['content.inventory.untracked', 'store'],
  [
    'content.inventory.negative_available',
    'gid://shopify/InventoryLevel/2011?inventory_item_id=201',
  ],
  [
    'content.inventory.committed_exceeds_on_hand',
    'gid://shopify/InventoryLevel/2011?inventory_item_id=201',
  ],
  ['content.media.dimensions_oversized', gid('MediaImage', 20)],
  ['content.product.description_missing', gid('Product', 3)],
  ['content.product.images_missing', gid('Product', 4)],
  ['content.product.price_zero', gid('ProductVariant', 501)],
  ['content.product.seo_missing', gid('Product', 5)],
  ['content.media.alt_missing', gid('MediaImage', 50)],
  ['content.product.sku_duplicate', '*'],
  ['content.media.processing_failed', gid('Product', 6)],
  ['content.inventory.stock_not_fulfillable', gid('ProductVariant', 701)],
  ['content.product.vendor_inconsistent', '*'],
  ['content.product.not_published', gid('Product', 9)],
  ['content.tax.mixed_taxable', gid('Product', 10)],
  ['content.media.dimensions_undersized', gid('MediaImage', 100)],
  ['content.media.alt_missing', gid('MediaImage', 100)],
  ['content.inventory.zero_available', gid('ProductVariant', 1101)],
  ['content.product.title_duplicate', '*'],
  // P8-05: a conversion that doesn't add up, and an ALL CAPS title among Title Case accessories.
  ['content.product.unit_conversion_wrong', gid('Product', 2)],
  ['content.product.title_case_inconsistent', '*'],
  ['content.product.compare_at_not_higher', gid('ProductVariant', 1201)],
  ['content.product.compare_at_not_higher', gid('ProductVariant', 1202)],
  ['content.media.aspect_inconsistent', gid('Product', 12)],
  ['content.collection.empty', gid('Collection', 3)],
  ['content.collection.image_missing', gid('Collection', 3)],
  ['content.collection.description_missing', gid('Collection', 3)],
  ['content.collection.seo_missing', gid('Collection', 3)],
  ['content.collection.products_uncovered', 'store'],
  // Menus (P8-01): a draft product and the empty collection in the main menu.
  ['content.navigation.hidden_target', gid('MenuItem', 4)],
  ['content.navigation.hidden_target', gid('MenuItem', 5)],
  // Link graph (P8-03): On Sale has products but no menu leads to it.
  ['content.linking.collection_not_in_menu', 'navigation:collections'],
  ['content.article.body_short', gid('Article', 1)],
  ['content.article.heading_hierarchy', gid('Article', 1)],
  ['content.article.image_alt_missing', gid('Article', 1)],
  ['content.article.broken_store_links', gid('Article', 1)],
  ['content.article.image_missing', gid('Article', 1)],
  ['content.article.excerpt_missing', gid('Article', 1)],
  ['content.article.seo_missing', gid('Article', 1)],
];

/**
 * Deterministic demo catalogue — the seeded-defect store of the content audits (P4-10). Products
 * 1–12 each carry deliberate defects, products 13–14 are clean controls, and every expected finding
 * is listed in `MOCK_EXPECTED_CONTENT_FINDINGS`. Keep the two in sync. Products beyond 14 (large
 * catalogues for load tests) are clean. All of product 14 is at a fulfilment service, whose place
 * Shopify names only when asked for it: whoever doesn't ask finds the product out of stock.
 */
export function createMockCatalog(options: MockCatalogOptions = {}): MockCatalog {
  const productCount = options.products ?? 14;
  const locationCount = options.locations ?? 2;
  const base = Date.parse('2026-11-01T00:00:00Z');
  const at = (index: number) => new Date(base + index * 3_600_000).toISOString();

  const locations: Line[] = Array.from({ length: locationCount }, (_, i) => ({
    id: gid('Location', i + 1),
    name: i === 0 ? 'Warehouse' : `Store ${i}`,
    isActive: true,
    fulfillsOnlineOrders: i === 0,
    address: { countryCode: 'US', city: i === 0 ? 'Austin' : 'Dallas' },
  }));

  const service: Line = {
    id: gid('Location', 900),
    name: 'Partner fulfilment centre',
    isActive: true,
    fulfillsOnlineOrders: true,
    isFulfillmentService: true,
    address: { countryCode: 'US', city: 'Reno' },
  };
  locations.push(service);

  const products: MockEntity[] = [];
  const inventoryItems: MockEntity[] = [];
  for (let n = 1; n <= productCount; n += 1) {
    const productId = gid('Product', n);
    const updatedAt = at(n);
    const product: Line = {
      id: productId,
      // 11 breaks the Accessories' Title Case (P8-05); 12 repeats 11's title.
      title: n === 11 ? 'DEMO PRODUCT 11' : `Demo Product ${n === 12 ? 11 : n}`,
      handle: `demo-product-${n}`,
      descriptionHtml: n === 3 ? '' : describe(n),
      vendor: n === 9 ? 'DEMO CO.' : 'Demo Co',
      productType: n % 2 === 0 ? 'Shirts' : 'Accessories',
      status: n === 8 ? 'DRAFT' : 'ACTIVE',
      tags: n % 3 === 0 ? ['sale'] : [],
      createdAt: at(0),
      updatedAt,
      publishedAt: n === 8 ? null : at(n),
      // Like Shopify: no online-store URL unless published there (8 is a draft, 9 isn't published).
      onlineStoreUrl:
        n === 8 || n === 9 ? null : `https://demo-store.com/products/demo-product-${n}`,
      totalInventory: 10,
      tracksInventory: true,
      hasOnlyDefaultVariant: n % 2 !== 0,
      templateSuffix: null,
      category: { id: 'gid://shopify/TaxonomyCategory/aa-1', fullName: 'Apparel & Accessories' },
      seo:
        n === 5
          ? { title: null, description: null }
          : { title: `Demo Product ${n}`, description: `Buy demo product ${n} online.` },
      featuredMedia: n === 4 ? null : { id: gid('MediaImage', n * 10) },
    };
    const variantIds = n % 2 === 0 ? [n * 100 + 1, n * 100 + 2] : [n * 100 + 1];
    const children: Line[] = variantIds.map((variantId, index) => ({
      id: gid('ProductVariant', variantId),
      title: variantIds.length > 1 ? (index === 0 ? 'Small' : 'Large') : 'Default Title',
      sku: n === 6 || n === 7 ? 'DUP-SKU' : `SKU-${variantId}`,
      barcode: n === 1 ? '4006381333932' : null,
      price: n === 5 ? '0.00' : '24.00',
      compareAtPrice: n === 12 ? '20.00' : n % 4 === 0 ? '30.00' : null,
      taxable: !(n === 10 && index === 1),
      inventoryPolicy: 'DENY',
      inventoryQuantity: 5,
      position: index + 1,
      selectedOptions: [{ name: 'Size', value: index === 0 ? 'Small' : 'Large' }],
      inventoryItem: {
        id: gid('InventoryItem', variantId),
        tracked: n !== 1,
        requiresShipping: true,
      },
      __parentId: productId,
    }));
    if (n !== 4) {
      const side = n === 2 ? 5000 : n === 10 ? 600 : 1200;
      children.push({
        id: gid('MediaImage', n * 10),
        mediaContentType: 'IMAGE',
        alt: n === 5 || n === 10 ? null : `Demo Product ${n}`,
        status: n === 6 ? 'FAILED' : 'READY',
        image: { url: `https://cdn.example/demo-${n}.jpg`, width: side, height: side },
        __parentId: productId,
      });
    }
    if (n === 12) {
      children.push({
        id: gid('MediaImage', n * 10 + 1),
        mediaContentType: 'IMAGE',
        alt: `Demo Product ${n} detail`,
        status: 'READY',
        image: { url: `https://cdn.example/demo-${n}-wide.jpg`, width: 1200, height: 600 },
        __parentId: productId,
      });
    }
    children.push({
      id: gid('Metafield', n),
      namespace: 'custom',
      key: 'material',
      type: 'single_line_text_field',
      value: 'Cotton',
      __parentId: productId,
    });
    if (n !== 8 && n !== 9) {
      children.push({
        isPublished: true,
        publishDate: at(n),
        publication: ONLINE_STORE,
        __parentId: productId,
      });
    }
    products.push({ updatedAt, lines: [product, ...children] });

    for (const variantId of variantIds) {
      const itemId = gid('InventoryItem', variantId);
      inventoryItems.push({
        updatedAt,
        lines: [
          {
            id: itemId,
            sku: n === 6 || n === 7 ? 'DUP-SKU' : `SKU-${variantId}`,
            tracked: n !== 1,
          },
          ...(n === 14 ? [service] : locations.filter((place) => place !== service)).map(
            (location, l) => {
              const negative = variantId === 201 && l === 1;
              // P7: stock only at the non-fulfilling store; P11: sold out everywhere.
              const available = negative ? -3 : n === 11 || (n === 7 && l === 0) ? 0 : 5;
              return {
                id: `gid://shopify/InventoryLevel/${variantId}${l}?inventory_item_id=${variantId}`,
                location: { id: location.id },
                quantities: [
                  { name: 'available', quantity: available },
                  { name: 'on_hand', quantity: negative ? 0 : available },
                  { name: 'committed', quantity: negative ? 3 : 0 },
                  { name: 'incoming', quantity: 0 },
                ],
                __parentId: itemId,
              };
            },
          ),
        ],
      });
    }
  }

  const collectionCount = options.collections ?? 3;
  const collections: MockEntity[] = Array.from({ length: collectionCount }, (_, i) => {
    const id = gid('Collection', i + 1);
    const smart = i === 1;
    const members = smart
      ? products.filter((_, p) => (p + 1) % 3 === 0)
      : i === 2
        ? []
        : products.filter((_, p) => p < 5 || p === 12 || p === 13);
    return {
      updatedAt: at(i),
      lines: [
        {
          id,
          title: smart ? 'On Sale' : i === 2 ? 'Empty Collection' : 'Featured',
          handle: smart ? 'on-sale' : i === 2 ? 'empty-collection' : 'featured',
          descriptionHtml: i === 2 ? '' : '<p>Hand-picked demo products.</p>',
          updatedAt: at(i),
          sortOrder: 'MANUAL',
          templateSuffix: null,
          image:
            i === 2
              ? null
              : {
                  url: `https://cdn.example/collection-${i + 1}.jpg`,
                  altText: 'Collection banner',
                  width: 2400,
                  height: 1200,
                },
          seo:
            i === 2
              ? { title: null, description: null }
              : { title: `Demo collection ${i + 1}`, description: 'Hand-picked demo products.' },
          ruleSet: smart
            ? {
                appliedDisjunctively: false,
                rules: [{ column: 'TAG', relation: 'EQUALS', condition: 'sale' }],
              }
            : null,
        },
        ...members.map((member) => ({ id: member.lines[0]?.id, __parentId: id })),
        {
          isPublished: true,
          publishDate: at(i),
          publication: ONLINE_STORE_UNNAMED,
          __parentId: id,
        },
      ],
    };
  });

  const articleCount = options.articles ?? 3;
  const blogId = gid('Blog', 1);
  const blogs: MockEntity[] = [
    {
      updatedAt: at(0),
      lines: [
        { id: blogId, title: 'News', handle: 'news' },
        ...Array.from({ length: articleCount }, (_, i) => ({
          id: gid('Article', i + 1),
          title: `Demo Article ${i + 1}`,
          handle: `demo-article-${i + 1}`,
          body: i === 0 ? SHORT_ARTICLE : longArticle(i + 1),
          summary: i === 0 ? null : 'How to keep cotton clothes soft.',
          author: { name: 'Demo Author' },
          isPublished: i !== articleCount - 1,
          publishedAt: i !== articleCount - 1 ? at(i) : null,
          updatedAt: at(i),
          tags: [],
          image:
            i === 0
              ? null
              : {
                  url: `https://cdn.example/article-${i + 1}.jpg`,
                  altText: 'Folded cotton shirts',
                  width: 1600,
                  height: 900,
                },
          seoTitle: i === 0 ? null : { value: `Demo article ${i + 1}` },
          seoDescription: i === 0 ? null : { value: 'Caring for cotton clothes.' },
          __parentId: blogId,
        })),
      ],
    },
  ];

  const pageCount = options.pages ?? 2;
  const pages: MockEntity[] = Array.from({ length: pageCount }, (_, i) => ({
    updatedAt: at(i),
    lines: [
      {
        id: gid('Page', i + 1),
        title: i === 0 ? 'About' : `Page ${i + 1}`,
        handle: i === 0 ? 'about' : `page-${i + 1}`,
        body: '<p>About the demo store.</p>',
        bodySummary: 'About the demo store.',
        isPublished: true,
        publishedAt: at(i),
        updatedAt: at(i),
        templateSuffix: null,
      },
    ],
  }));

  return {
    shopName: 'Demo Store',
    locations,
    products,
    inventoryItems,
    collections,
    blogs,
    pages,
    menus: demoMenus(),
  };
}

const selections = (productIds: readonly string[]): Line => ({
  pageInfo: { hasNextPage: false },
  nodes: productIds.map((id) => ({ product: { id }, variantIds: null })),
});

/** The 2026-07 model of a mock collection: tag rules as conditions, manual members as selections. */
export function mockCollectionSources(entity: MockEntity): Line[] {
  const [collection, ...children] = entity.lines;
  const id = String(collection?.id ?? '');
  const ruleSet = (collection?.ruleSet ?? null) as {
    appliedDisjunctively: boolean;
    rules: { column: string; relation: string; condition: string }[];
  } | null;
  const members = children.flatMap((child) =>
    typeof child.id === 'string' && child.id.startsWith('gid://shopify/Product/') ? [child.id] : [],
  );
  return [
    {
      __typename: 'CollectionConditionsSource',
      id: id.replace('/Collection/', '/CollectionSource/'),
      targetType: 'PRODUCTS',
      inclusion: {
        matchType: ruleSet ? (ruleSet.appliedDisjunctively ? 'ANY' : 'ALL') : null,
        conditions: (ruleSet?.rules ?? []).map((rule) =>
          rule.column === 'TAG'
            ? {
                __typename: 'CollectionSourceInclusionConditionProductTag',
                tagRelation: 'TAGGED_WITH',
                values: [rule.condition],
                matchType: 'ANY',
              }
            : { __typename: 'CollectionSourceInclusionConditionUnknown' },
        ),
        selections: selections(ruleSet ? [] : members),
      },
      exclusion: { matchType: null, conditions: [], selections: selections([]) },
    },
  ];
}

const menuItem = (
  id: number,
  title: string,
  type: string,
  url: string,
  resourceId: string | null = null,
  items: Line[] = [],
): Line => ({ id: gid('MenuItem', id), title, type, url, resourceId, items });

/**
 * Main menu and footer (P8-01): items 4 (a draft product), 5 (the empty collection) and 9 (a page
 * the storefront doesn't have) lead nowhere; the rest are clean controls.
 */
function demoMenus(): Line[] {
  return [
    {
      id: gid('Menu', 1),
      handle: 'main-menu',
      title: 'Main menu',
      isDefault: true,
      items: [
        menuItem(1, 'Home', 'FRONTPAGE', '/'),
        menuItem(2, 'Featured', 'COLLECTION', '/collections/featured', gid('Collection', 1), [
          menuItem(3, 'Demo Product 1', 'PRODUCT', '/products/demo-product-1', gid('Product', 1)),
          menuItem(4, 'Old favourite', 'PRODUCT', '/products/demo-product-8', gid('Product', 8)),
        ]),
        menuItem(
          5,
          'Coming soon',
          'COLLECTION',
          '/collections/empty-collection',
          gid('Collection', 3),
        ),
        menuItem(6, 'About', 'PAGE', '/pages/about', gid('Page', 1)),
      ],
    },
    {
      id: gid('Menu', 2),
      handle: 'footer',
      title: 'Footer menu',
      isDefault: true,
      items: [
        menuItem(7, 'Search', 'SEARCH', '/search'),
        menuItem(8, 'News', 'BLOG', '/blogs/news', gid('Blog', 1)),
        menuItem(9, 'Shipping', 'HTTP', '/pages/shipping'),
      ],
    },
  ];
}

export interface MockShopifyOptions {
  shop: string;
  clientId?: string;
  clientSecret?: string;
  /** Static tokens accepted as legacy admin-app tokens. */
  legacyTokens?: string[];
  catalog?: MockCatalog;
  grantedScopes?: readonly string[];
  port?: number;
  /** Response of `GET /` on the shop domain (the storefront); without it the path is a 404. */
  storefront?: { status: number; location?: string };
}

export interface MockShopify {
  shop: string;
  port: number;
  clientId: string;
  clientSecret: string;
  /** Requests received (method + path + GraphQL operation kind). */
  requests: { method: string; path: string; kind: string }[];
  catalog: MockCatalog;
  issueAuthorizationCode(): string;
  /** Next N GraphQL requests are answered with a THROTTLED error. */
  throttleNext(count: number): void;
  /** The app's IP allowlist leaves the caller out: Admin API requests get a bare 403 until allowed. */
  enforceAllowlist(on: boolean): void;
  /** Expires every issued access token now (forces a refresh / re-mint). */
  expireAccessTokens(): void;
  /** Simulates an uninstall: every token stops working and no new token can be issued. */
  revokeAll(): void;
  webhookSubscriptions: { id: string; topic: string; uri: string }[];
  close(): Promise<void>;
}

interface TokenRecord {
  expiresAt: number | null;
}

const BULK_ROOTS = ['products', 'inventoryItems', 'collections', 'blogs', 'pages'] as const;
type BulkRoot = (typeof BULK_ROOTS)[number];

export async function startMockShopify(options: MockShopifyOptions): Promise<MockShopify> {
  const clientId = options.clientId ?? 'mock-client-id-0001';
  const clientSecret = options.clientSecret ?? 'mock-client-secret-0001';
  const catalog = options.catalog ?? createMockCatalog();
  const scopes = options.grantedScopes ?? SHOPIFY_SCOPES;
  const requests: MockShopify['requests'] = [];
  const codes = new Set<string>();
  const accessTokens = new Map<string, TokenRecord>(
    (options.legacyTokens ?? []).map((t) => [t, { expiresAt: null }]),
  );
  const refreshTokens = new Set<string>();
  const operations = new Map<string, { root: BulkRoot; since: string | null }>();
  const webhookSubscriptions: MockShopify['webhookSubscriptions'] = [];
  let throttle = 0;
  let installed = true;
  let allowlisted = true;
  let operationSeq = 0;

  const token = (prefix: string) => `${prefix}_${randomBytes(16).toString('hex')}`;

  const issue = (expiring: boolean, ttlSeconds: number | null, withRefresh: boolean) => {
    const accessToken = token('shpat');
    accessTokens.set(accessToken, {
      expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null,
    });
    const response: Record<string, unknown> = {
      access_token: accessToken,
      scope: scopes.join(','),
    };
    if (expiring && ttlSeconds) {
      response.expires_in = ttlSeconds;
    }
    if (withRefresh) {
      const refreshToken = token('shprt');
      refreshTokens.add(refreshToken);
      response.refresh_token = refreshToken;
      response.refresh_token_expires_in = 7_776_000;
    }
    return response;
  };

  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let data = '';
      req.on('data', (chunk: Buffer) => {
        data += chunk.toString();
      });
      req.on('end', () => resolve(data));
    });

  const send = (
    res: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const tokenEndpoint = (res: ServerResponse, form: URLSearchParams) => {
    if (
      !installed ||
      form.get('client_id') !== clientId ||
      form.get('client_secret') !== clientSecret
    ) {
      send(res, 401, { error: 'invalid_client' });
      return;
    }
    const grant = form.get('grant_type');
    if (grant === 'refresh_token') {
      const presented = form.get('refresh_token') ?? '';
      if (!refreshTokens.delete(presented)) {
        send(res, 401, {
          error: 'invalid_request',
          error_description: 'This request requires an active refresh_token',
        });
        return;
      }
      send(res, 200, issue(true, 3600, true));
      return;
    }
    if (grant === 'client_credentials') {
      send(res, 200, issue(true, 86_399, false));
      return;
    }
    const code = form.get('code') ?? '';
    if (!codes.delete(code)) {
      send(res, 400, { error: 'invalid_request', error_description: 'Invalid authorization code' });
      return;
    }
    const expiring = form.get('expiring') === '1';
    send(res, 200, issue(expiring, expiring ? 3600 : null, expiring));
  };

  const cost = {
    requestedQueryCost: 10,
    throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1990, restoreRate: 100 },
  };

  const graphql = (req: IncomingMessage, res: ServerResponse, raw: string) => {
    const record = accessTokens.get(String(req.headers['x-shopify-access-token'] ?? ''));
    if (!record || (record.expiresAt !== null && record.expiresAt < Date.now())) {
      requests.push({ method: 'POST', path: req.url ?? '', kind: 'unauthorized' });
      send(res, 401, {
        errors: '[API] Invalid API key or access token (unrecognized login or wrong password)',
      });
      return;
    }
    const { query, variables = {} } = JSON.parse(raw) as {
      query: string;
      variables?: Record<string, unknown>;
    };
    const headers = { 'x-shopify-api-version': SHOPIFY_API_VERSION };
    if (throttle > 0) {
      throttle -= 1;
      requests.push({ method: 'POST', path: req.url ?? '', kind: 'throttled' });
      send(
        res,
        200,
        {
          errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
          extensions: {
            cost: {
              requestedQueryCost: 10,
              throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 0, restoreRate: 1000 },
            },
          },
        },
        headers,
      );
      return;
    }
    const reply = (kind: string, data: unknown) => {
      requests.push({ method: 'POST', path: req.url ?? '', kind });
      send(res, 200, { data, extensions: { cost } }, headers);
    };
    const origin = `http://${req.headers.host ?? options.shop}`;

    if (query.includes('bulkOperationRunQuery')) {
      const document = String(variables.query ?? '');
      const root = BULK_ROOTS.find((candidate) =>
        new RegExp(`^\\{\\s*${candidate}\\b`).test(document),
      );
      if (!root) {
        reply('bulk-run', {
          bulkOperationRunQuery: {
            bulkOperation: null,
            userErrors: [{ message: 'Unsupported query', code: 'INVALID' }],
          },
        });
        return;
      }
      operationSeq += 1;
      const id = `gid://shopify/BulkOperation/${operationSeq}`;
      operations.set(id, { root, since: /updated_at:>'([^']+)'/.exec(document)?.[1] ?? null });
      reply('bulk-run', {
        bulkOperationRunQuery: { bulkOperation: { id, status: 'CREATED' }, userErrors: [] },
      });
      return;
    }
    if (query.includes('bulkOperation(id')) {
      const id = String(variables.id ?? '');
      const operation = operations.get(id);
      const entities = operation ? selectEntities(catalog, operation.root, operation.since) : [];
      reply('bulk-status', {
        bulkOperation: operation
          ? {
              id,
              status: 'COMPLETED',
              errorCode: null,
              objectCount: String(entities.reduce((sum, entity) => sum + entity.lines.length, 0)),
              rootObjectCount: String(entities.length),
              url: entities.length > 0 ? `${origin}/bulk/${encodeURIComponent(id)}.jsonl` : null,
              partialDataUrl: null,
            }
          : null,
      });
      return;
    }
    if (query.includes('query CollectionSources')) {
      const first = Number(variables.first ?? 10);
      const offset = Number(variables.cursor ?? 0);
      const page = catalog.collections.slice(offset, offset + first);
      const more = offset + first < catalog.collections.length;
      reply('collection-sources', {
        collections: {
          pageInfo: { hasNextPage: more, endCursor: more ? String(offset + first) : null },
          nodes: page.map((entity) => {
            const id = String(entity.lines[0]?.id ?? '');
            return {
              id,
              sources: catalog.collectionSources?.[id] ?? mockCollectionSources(entity),
            };
          }),
        },
      });
      return;
    }
    if (query.includes('menus(')) {
      if (!scopes.includes('read_online_store_navigation')) {
        requests.push({ method: 'POST', path: req.url ?? '', kind: 'menus' });
        send(
          res,
          200,
          {
            errors: [
              {
                message: 'Access denied for menus field.',
                extensions: { code: 'ACCESS_DENIED' },
              },
            ],
          },
          headers,
        );
        return;
      }
      reply('menus', {
        menus: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: catalog.menus },
      });
      return;
    }
    if (query.includes('locations(')) {
      const nodes = query.includes('includeLegacy: true')
        ? catalog.locations
        : catalog.locations.filter((place) => !place.isFulfillmentService);
      reply('locations', {
        locations: { pageInfo: { hasNextPage: false, endCursor: null }, nodes },
      });
      return;
    }
    if (query.includes('webhookSubscriptionCreate')) {
      const subscription = {
        id: `gid://shopify/WebhookSubscription/${webhookSubscriptions.length + 1}`,
        topic: String(variables.topic),
        uri: String(variables.uri),
      };
      webhookSubscriptions.push(subscription);
      reply('webhook-create', {
        webhookSubscriptionCreate: {
          webhookSubscription: { id: subscription.id, topic: subscription.topic },
          userErrors: [],
        },
      });
      return;
    }
    if (query.includes('webhookSubscriptions(')) {
      reply('webhook-list', {
        webhookSubscriptions: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: webhookSubscriptions,
        },
      });
      return;
    }
    if (query.includes('shop {')) {
      reply('shop', {
        shop: {
          id: 'gid://shopify/Shop/1',
          name: catalog.shopName,
          myshopifyDomain: options.shop,
          primaryDomain: { host: 'demo-store.com', url: 'https://demo-store.com' },
          currencyCode: 'USD',
          ianaTimezone: 'America/Chicago',
          plan: { publicDisplayName: 'Development', partnerDevelopment: true, shopifyPlus: false },
        },
        currentAppInstallation: { accessScopes: scopes.map((handle) => ({ handle })) },
      });
      return;
    }
    requests.push({ method: 'POST', path: req.url ?? '', kind: 'unknown' });
    send(res, 200, { errors: [{ message: 'Mock: unsupported query' }] }, headers);
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      const raw = await readBody(req);
      if (req.method === 'POST' && path === '/admin/oauth/access_token') {
        requests.push({ method: 'POST', path, kind: 'token' });
        tokenEndpoint(res, new URLSearchParams(raw));
        return;
      }
      if (req.method === 'POST' && path === `/admin/api/${SHOPIFY_API_VERSION}/graphql.json`) {
        if (!allowlisted) {
          requests.push({ method: 'POST', path, kind: 'refused' });
          send(res, 403, {});
          return;
        }
        graphql(req, res, raw);
        return;
      }
      const bulk = /^\/bulk\/(.+)\.jsonl$/.exec(path);
      if (req.method === 'GET' && bulk?.[1]) {
        requests.push({ method: 'GET', path, kind: 'jsonl' });
        const operation = operations.get(decodeURIComponent(bulk[1]));
        if (!operation) {
          send(res, 404, { error: 'not found' });
          return;
        }
        res.writeHead(200, { 'content-type': 'application/jsonl' });
        for (const entity of selectEntities(catalog, operation.root, operation.since)) {
          for (const line of entity.lines) {
            res.write(`${JSON.stringify(line)}\n`);
          }
        }
        res.end();
        return;
      }
      if (req.method === 'GET' && path === '/' && options.storefront) {
        // How the store's own myshopify.com domain answers a visitor (redirect or content).
        requests.push({ method: 'GET', path, kind: 'storefront' });
        res.writeHead(options.storefront.status, {
          'content-type': 'text/html; charset=utf-8',
          ...(options.storefront.location ? { location: options.storefront.location } : {}),
        });
        res.end('<!doctype html><title>Storefront</title>');
        return;
      }
      send(res, 404, { error: 'not found' });
    })();
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    shop: options.shop,
    port,
    clientId,
    clientSecret,
    requests,
    catalog,
    webhookSubscriptions,
    issueAuthorizationCode: () => {
      const code = randomBytes(12).toString('hex');
      codes.add(code);
      return code;
    },
    throttleNext: (count) => {
      throttle = count;
    },
    enforceAllowlist: (on) => {
      allowlisted = !on;
    },
    expireAccessTokens: () => {
      for (const record of accessTokens.values()) {
        if (record.expiresAt !== null) {
          record.expiresAt = Date.now() - 1;
        }
      }
    },
    revokeAll: () => {
      installed = false;
      accessTokens.clear();
      refreshTokens.clear();
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function selectEntities(catalog: MockCatalog, root: BulkRoot, since: string | null): MockEntity[] {
  const entities = catalog[root];
  if (!since) {
    return entities;
  }
  if (root === 'inventoryItems') {
    // The filter sits on the levels: every item exports, only changed levels follow it.
    return entities.map((entity) =>
      entity.updatedAt > since ? entity : { ...entity, lines: entity.lines.slice(0, 1) },
    );
  }
  return entities.filter((entity) => entity.updatedAt > since);
}
