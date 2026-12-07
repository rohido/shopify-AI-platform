import type { StoreMenu, StoreMenuItem } from '@qa/core';
import { describe, expect, it } from 'vitest';
import {
  type CatalogRecord,
  type Rule,
  runRules,
  STOREFRONT_RULES,
  type StorefrontAuditInput,
  type StorefrontPage,
  storefrontFacts,
} from '../src/index.js';
import * as S from '../src/storefront/rules.js';
import { ORIGIN } from './builders.js';

const url = (path: string) => new URL(path, ORIGIN).href;
const HOST = new URL(ORIGIN).hostname;

let ids = 0;
function record(
  kind: CatalogRecord['kind'],
  handle: string,
  overrides: Partial<CatalogRecord> = {},
): CatalogRecord {
  ids += 1;
  return {
    kind,
    externalId: `${kind}-${handle}`,
    storefrontId: String(ids),
    title: handle.replace(/-/g, ' '),
    handle,
    blogHandle: null,
    hiddenBecause: null,
    listed: true,
    adminUrl: null,
    liveProducts: kind === 'COLLECTION' ? 3 : null,
    purchasableProducts: kind === 'COLLECTION' ? 3 : null,
    ...overrides,
  };
}

const R = {
  shirt: record('PRODUCT', 'shirt'),
  mug: record('PRODUCT', 'mug'),
  oldTee: record('PRODUCT', 'old-tee', { hiddenBecause: 'Draft' }),
  vintage: record('PRODUCT', 'vintage', { hiddenBecause: 'Archived' }),
  cap: record('PRODUCT', 'cap'),
  hat: record('PRODUCT', 'hat'),
  summer: record('COLLECTION', 'summer'),
  winter: record('COLLECTION', 'winter'),
  comingSoon: record('COLLECTION', 'coming-soon', { liveProducts: 0, purchasableProducts: 0 }),
  secret: record('COLLECTION', 'secret', { hiddenBecause: 'Not published on the Online Store' }),
  about: record('PAGE', 'about'),
  faq: record('PAGE', 'faq', { hiddenBecause: 'Unpublished' }),
  hello: record('ARTICLE', 'hello', { blogHandle: 'news' }),
};

function page(
  path: string,
  status: number | null,
  options: { served?: CatalogRecord; finalPath?: string; links?: string[] } = {},
): StorefrontPage {
  return {
    url: url(path),
    finalUrl: options.finalPath ? url(options.finalPath) : null,
    status,
    resource: options.served
      ? { kind: options.served.kind, storefrontId: options.served.storefrontId ?? '' }
      : null,
    links: (options.links ?? []).map((link) => ({ url: url(link), text: `Go to ${link}` })),
  };
}

const PAGES: StorefrontPage[] = [
  page('/', 200, {
    links: ['/products/shirt', '/products/old-tee', '/collections/secret', '/pages/faq'],
  }),
  page('/products/shirt', 200, { served: R.shirt }),
  page('/products/mug', 404),
  page('/products/vintage', 200, { served: R.vintage }),
  page('/products/cap', 200, { finalPath: '/collections/all' }),
  page('/products/hat', 200, { finalPath: '/en-us/products/hat', served: R.hat }),
  page('/collections/summer', 200, { served: R.summer, links: ['/pages/about'] }),
  page('/collections/summer?page=3', 200, { served: R.summer }),
  page('/collections/winter', 200, {
    served: R.winter,
    links: ['/collections/winter/products/shirt'],
  }),
  page('/blogs/news/hello', 200, { served: R.hello }),
  page('/pages/shipping', 404),
];

let itemIds = 0;
function item(
  title: string,
  kind: StoreMenuItem['kind'],
  path: string | null,
  target: CatalogRecord | string | null = null,
  items: StoreMenuItem[] = [],
): StoreMenuItem {
  itemIds += 1;
  return {
    externalId: `item-${itemIds}`,
    title,
    kind,
    url: path,
    resourceExternalId: typeof target === 'string' ? target : (target?.externalId ?? null),
    items,
  };
}

const MENUS: StoreMenu[] = [
  {
    externalId: 'menu-main',
    handle: 'main-menu',
    title: 'Main menu',
    isDefault: true,
    items: [
      item('Summer', 'COLLECTION', '/collections/summer', R.summer, [
        item('Shirt', 'PRODUCT', '/products/shirt', R.shirt),
      ]),
      item('Secret', 'COLLECTION', '/collections/secret', R.secret),
      item('Coming soon', 'COLLECTION', '/collections/coming-soon', R.comingSoon),
      item('Gone', 'PRODUCT', '/products/gone', 'PRODUCT-deleted'),
    ],
  },
  {
    externalId: 'menu-footer',
    handle: 'footer',
    title: 'Footer menu',
    isDefault: true,
    items: [
      item('Shipping', 'URL', '/pages/shipping'),
      item('Search', 'BUILT_IN', '/search'),
      item('FAQ', 'URL', '/pages/faq'),
      item('Partner', 'URL', 'https://partner.example/deals'),
    ],
  },
];

function input(overrides: Partial<StorefrontAuditInput> = {}): StorefrontAuditInput {
  return {
    origin: ORIGIN,
    siteHosts: [HOST, `www.${HOST}`],
    crawlComplete: true,
    source: 'Store admin API',
    records: Object.values(R),
    pages: PAGES,
    menus: MENUS,
    ...overrides,
  };
}

const run = (rule: Rule<StorefrontAuditInput>, data: StorefrontAuditInput) => {
  const result = runRules([rule], data);
  return {
    execution: result.executions[0],
    findings: result.findings.map((entry) => ({ ...entry.finding, severity: entry.severity })),
  };
};
const keys = (rule: Rule<StorefrontAuditInput>, data = input()) =>
  run(rule, data).findings.map((finding) => [finding.entityKey, finding.detail]);

describe('storefront ↔ admin reconciliation (P8-01)', () => {
  it('flag live records whose URL fails or lands elsewhere, not market redirects', () => {
    expect(keys(S.liveUnreachable)).toEqual([
      ['PRODUCT-mug', 'Product “mug”: HTTP 404'],
      ['PRODUCT-cap', 'Product “cap”: redirects to /collections/all'],
    ]);
    const outcome = S.liveUnreachable.evaluate(input());
    // shirt, mug, cap, hat, summer, winter, hello were requested; hat's market redirect is fine.
    expect(outcome.checked).toEqual(
      expect.arrayContaining([
        'PRODUCT-shirt',
        'PRODUCT-hat',
        'COLLECTION-summer',
        'ARTICLE-hello',
      ]),
    );
    // A failed fetch or a locked storefront says nothing about the record.
    const unknown = input({
      pages: [page('/products/mug', null), page('/products/cap', 200, { finalPath: '/password' })],
    });
    expect(S.liveUnreachable.evaluate(unknown)).toMatchObject({ applicable: 0, findings: [] });
  });

  it('flag hidden records the storefront still served, matched by the id the page prints', () => {
    expect(keys(S.hiddenReachable)).toEqual([['PRODUCT-vintage', 'Product “vintage”: Archived']]);
    // A complete crawl judged every record; a capped one every record the storefront served —
    // hidden or live, so a record published since (or with corrected admin data) counts as fixed.
    expect(S.hiddenReachable.evaluate(input()).checked).toEqual(
      expect.arrayContaining(['PRODUCT-old-tee', 'PAGE-faq', 'COLLECTION-secret']),
    );
    const capped = S.hiddenReachable.evaluate(input({ crawlComplete: false })).checked ?? [];
    expect(capped).toEqual(expect.arrayContaining(['PRODUCT-vintage', 'PRODUCT-shirt']));
    expect(capped).not.toContain('PRODUCT-old-tee');
  });

  it('list pages linking to hidden records, leaving menu targets to the menu rule', () => {
    const [finding] = run(S.linksToHidden, input()).findings;
    expect(keys(S.linksToHidden)).toEqual([
      ['PRODUCT-old-tee', 'Product “old tee” (Draft) is linked from 1 page'],
    ]);
    expect(finding?.evidence[0]).toMatchObject({
      kind: 'list',
      items: ['/ — “Go to /products/old-tee”'],
    });
    // Without menus the hidden collection and page are reported here instead.
    expect(keys(S.linksToHidden, input({ menus: [] })).map(([key]) => key)).toEqual([
      'PRODUCT-old-tee',
      'COLLECTION-secret',
      'PAGE-faq',
    ]);
    expect(S.linksToHidden.evaluate(input({ crawlComplete: false })).checked).toEqual([]);
  });

  it('flag a collection page that lists no product while some can be bought', () => {
    expect(keys(S.collectionShowsNothing)).toEqual([
      [
        'COLLECTION-summer',
        'Collection “summer”: 3 purchasable products in the admin, none on the page',
      ],
    ]);
    expect(run(S.collectionShowsNothing, input()).findings[0]?.pageUrl).toBe(
      url('/collections/summer'),
    );
    // A product link in the header menu (on every page) is navigation, not the grid.
    const withMenu = input({
      pages: PAGES.map((entry) => ({
        ...entry,
        links: [...entry.links, { url: url('/products/shirt'), text: 'Shirt' }],
      })),
    });
    expect(keys(S.collectionShowsNothing, withMenu).map(([key]) => key)).toEqual([
      'COLLECTION-summer',
    ]);
    // Nothing to buy: an empty page is expected (the Content rules report the collection).
    const soldOut = input({
      records: Object.values(R).map((entry) =>
        entry === R.summer ? { ...entry, purchasableProducts: 0 } : entry,
      ),
    });
    expect(keys(S.collectionShowsNothing, soldOut)).toEqual([]);
  });

  it('flag menu items leading to hidden, deleted or empty records', () => {
    const findings = run(S.menuHiddenTarget, input()).findings;
    expect(
      findings.map((finding) => [finding.entityKey, finding.severity, finding.detail]),
    ).toEqual([
      [
        'item-3',
        'HIGH',
        'Main menu › Secret: Collection “secret”: Not published on the Online Store',
      ],
      [
        'item-4',
        'MEDIUM',
        'Main menu › Coming soon: Collection “coming soon” has no live products',
      ],
      ['item-5', 'HIGH', 'Main menu › Gone: Product no longer exists'],
      ['item-8', 'HIGH', 'Footer menu › FAQ: Page “faq”: Unpublished'],
    ]);
    expect(findings[1]?.findingType).toBe('WARNING');
    // Built-in items and other sites aren't judged; clean record items are (and pass).
    expect(S.menuHiddenTarget.evaluate(input()).checked).toEqual(
      expect.arrayContaining(['item-1', 'item-2']),
    );
    expect(S.menuHiddenTarget.evaluate(input()).checked).not.toContain('item-7');
  });

  it('flag menu URLs that failed in the crawl, once per item', () => {
    expect(keys(S.menuBrokenLink)).toEqual([['item-6', 'Footer menu › Shipping: HTTP 404']]);
    // The deleted product's URL wasn't crawled, the hidden page is the other rule's.
    expect(S.menuBrokenLink.evaluate(input({ menus: [] }))).toMatchObject({
      applicable: 0,
      findings: [],
    });
  });

  it('summarise records and menus for the dashboard', () => {
    const facts = storefrontFacts(input());
    expect(facts.records).toEqual([
      {
        kind: 'PRODUCT',
        live: 4,
        hidden: 2,
        liveCrawled: 4,
        liveFailing: 2,
        hiddenOpened: 1,
        hiddenLinked: 1,
        orphans: 3,
      },
      {
        kind: 'COLLECTION',
        live: 3,
        hidden: 1,
        liveCrawled: 2,
        liveFailing: 0,
        hiddenOpened: 0,
        hiddenLinked: 0,
        orphans: 3,
      },
      {
        kind: 'PAGE',
        live: 1,
        hidden: 1,
        liveCrawled: 0,
        liveFailing: 0,
        hiddenOpened: 0,
        hiddenLinked: 0,
        orphans: 0,
      },
      {
        kind: 'ARTICLE',
        live: 1,
        hidden: 0,
        liveCrawled: 1,
        liveFailing: 0,
        hiddenOpened: 0,
        hiddenLinked: 0,
        orphans: 1,
      },
    ]);
    expect(facts.menus).toEqual([
      { handle: 'main-menu', title: 'Main menu', items: 5, problems: 3 },
      { handle: 'footer', title: 'Footer menu', items: 4, problems: 2 },
    ]);
    expect(STOREFRONT_RULES).toHaveLength(9);
  });
});

describe('internal link graph (P8-03)', () => {
  const G = {
    tee: record('PRODUCT', 'tee'),
    mug: record('PRODUCT', 'mug'),
    hidden: record('PRODUCT', 'secret-sku', { listed: false }),
    deep: record('PRODUCT', 'deep'),
    giftBox: record('PRODUCT', 'gift-box'),
    shirts: record('COLLECTION', 'shirts', { liveProducts: 2 }),
    gifts: record('COLLECTION', 'gifts', { liveProducts: 1 }),
    archive: record('COLLECTION', 'archive', { liveProducts: 0, purchasableProducts: 0 }),
    about: record('PAGE', 'about'),
    promo: record('PAGE', 'promo'),
    hello: record('ARTICLE', 'hello', { blogHandle: 'news' }),
  };
  // home → shirts → tee, gifts → news → deep (4 clicks); promo (linked from nowhere) → gift box.
  const graph: StorefrontPage[] = [
    page('/', 200, { links: ['/collections/shirts', '/pages/about'] }),
    page('/collections/shirts', 200, {
      served: G.shirts,
      links: ['/collections/shirts/products/tee', '/collections/gifts'],
    }),
    page('/collections/gifts', 200, { served: G.gifts, links: ['/blogs/news'] }),
    page('/blogs/news', 200, { links: ['/products/deep'] }),
    page('/products/tee', 200, { served: G.tee }),
    page('/products/deep', 200, { served: G.deep }),
    page('/products/mug', 200, { served: G.mug }),
    page('/products/secret-sku', 200, { served: G.hidden }),
    page('/pages/about', 200, { served: G.about }),
    page('/pages/promo', 200, { served: G.promo, links: ['/products/gift-box'] }),
    page('/products/gift-box', 200, { served: G.giftBox }),
    page('/blogs/news/hello', 200, { served: G.hello }),
  ];
  const menus: StoreMenu[] = [
    {
      externalId: 'menu-main',
      handle: 'main-menu',
      title: 'Main menu',
      isDefault: true,
      items: [
        item('Shirts', 'COLLECTION', '/collections/shirts', G.shirts),
        item('About', 'PAGE', '/pages/about', G.about),
      ],
    },
  ];
  const linking = (overrides: Partial<StorefrontAuditInput> = {}) =>
    input({ records: Object.values(G), pages: graph, menus, ...overrides });

  it('find live records no page links to, leaving unlisted products alone', () => {
    const findings = run(S.orphanRecords, linking()).findings;
    expect(
      findings.map((finding) => [finding.entityKey, finding.severity, finding.detail]),
    ).toEqual([
      ['orphans:product', 'MEDIUM', '1 live product with no links from other pages'],
      ['orphans:collection', 'MEDIUM', '1 live collection with no links from other pages'],
      ['orphans:page', 'LOW', '1 live page with no links from other pages'],
      ['orphans:article', 'LOW', '1 live article with no links from other pages'],
    ]);
    expect(findings[0]?.evidence[0]).toMatchObject({ items: ['mug — /products/mug'] });
    // Without a complete crawl "no page links here" can't be concluded.
    expect(S.orphanRecords.evaluate(linking({ crawlComplete: false }))).toMatchObject({
      applicable: 0,
      findings: [],
    });
  });

  it('count clicks from the home page, flagging deep and unreachable products', () => {
    const [finding] = run(S.deepRecords, linking()).findings;
    expect(finding).toMatchObject({
      entityKey: 'deep:product',
      detail: '2 products more than 3 clicks from the home page',
    });
    expect(finding?.evidence[0]).toMatchObject({
      rows: [
        ['gift box — /products/gift-box', 'No path'],
        ['deep — /products/deep', '4'],
      ],
    });
    // The click budget is a project setting.
    const relaxed = runRules([S.deepRecords], linking(), {
      [S.deepRecords.id]: { enabled: true, options: { maxClicks: 4 } },
    });
    expect(relaxed.findings.map((entry) => entry.finding.detail)).toEqual([
      '1 product more than 4 clicks from the home page',
    ]);
  });

  it('list live collections with products that no menu leads to', () => {
    expect(keys(S.collectionsOffMenu, linking())).toEqual([
      ['navigation:collections', '1 of 2 live collections are in no menu'],
    ]);
    expect(S.collectionsOffMenu.evaluate(linking({ menus: [] })).applicable).toBe(0);
  });

  it('summarise click depth, hubs and navigation coverage', () => {
    const facts = storefrontFacts(linking());
    expect(facts.linking?.clickDepth).toEqual([
      { kind: 'PRODUCT', counts: [0, 1, 0, 1, 0], unreachable: 1 },
      { kind: 'COLLECTION', counts: [1, 1, 0, 0, 0], unreachable: 0 },
    ]);
    expect(facts.linking?.hubs[0]).toEqual({ url: url('/'), outbound: 2, inbound: 0 });
    expect(facts.linking?.notInNavigation).toBe(1);
    expect(facts.records.map((row) => [row.kind, row.orphans])).toEqual([
      ['PRODUCT', 1],
      ['COLLECTION', 1],
      ['PAGE', 1],
      ['ARTICLE', 1],
    ]);
  });
});
