import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { ModuleResultsDto, StoreOverviewDto, TestRunDetailDto } from '@qa/core';
import type { MockShopify } from '@qa/shopify/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import { startShopifyMock } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  type ProviderOverrides,
  resetState,
  type TestApp,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const SHOP = 'reconcile-test.myshopify.com';
const TOKEN = `shpat_${'7e3d5a91'.repeat(4)}`;
const SITE = 'reconcile-store.com';
const ORIGIN = `http://${SITE}`;
/** Test servers bind to IPv4 loopback only; the crawler reaches them through connect overrides. */
const LOOPBACK = '127.0.0.1';
const gid = (type: string, id: number) => `gid://shopify/${type}/${id}`;

/** What the theme prints for Shopify's analytics: the record a page renders. */
const meta = (type: string, id: number) =>
  `<script>var meta = {"page":{"pageType":"${type}","resourceType":"${type}","resourceId":${id}}};</script>`;

/** The theme renders the mock store's main menu and footer on every page (P8-01 menus). */
const NAV = [
  '/collections/featured',
  '/products/demo-product-1',
  '/products/demo-product-8',
  '/collections/empty-collection',
  '/pages/about',
  '/search',
  '/blogs/news',
  '/pages/shipping',
]
  .map((href) => `<a href="${href}">${href}</a>`)
  .join('');

/** What the theme prints when the store doesn't sell a product to whoever is looking. */
const SOLD_OUT = `<button disabled>Sold out</button><script type="application/ld+json">${JSON.stringify(
  {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: 'Demo Product 13',
    offers: {
      '@type': 'Offer',
      price: '24.00',
      priceCurrency: 'USD',
      availability: 'https://schema.org/OutOfStock',
    },
  },
)}</script>`;

function html(title: string, body: string, resource = ''): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>${resource}</head>
<body><header><nav>${NAV}</nav></header><main><h1>${title}</h1>${body}</main></body></html>`;
}

function page(path: string): string | null {
  switch (path) {
    case '/':
      return html(
        'Home',
        // Product 9 isn't published on the online store; article 3 is unpublished.
        '<a href="/products/demo-product-2">Two</a><a href="/products/demo-product-9">Nine</a>' +
          '<a href="/products/demo-product-13">Thirteen</a>' +
          '<a href="/collections/on-sale">Sale</a><a href="/blogs/news/demo-article-3">Draft post</a>',
      );
    case '/products/demo-product-1':
    case '/collections/featured/products/demo-product-1':
      return html('Demo Product 1', '<p>One.</p>', meta('product', 1));
    // In stock in the admin, but not for this shopper.
    case '/products/demo-product-13':
      return html('Demo Product 13', SOLD_OUT, meta('product', 13));
    case '/collections/featured':
      return html(
        'Featured',
        '<a href="/collections/featured/products/demo-product-1">One</a>',
        meta('collection', 1),
      );
    // Three purchasable products in the admin, an empty grid on the storefront.
    case '/collections/on-sale':
      return html('On Sale', '<p>No products found.</p>', meta('collection', 2));
    case '/collections/empty-collection':
      return html('Empty Collection', '<p>Nothing here yet.</p>', meta('collection', 3));
    case '/pages/about':
      return html('About', '<p>About us.</p>', meta('page', 1));
    case '/blogs/news':
      return html('News', '<p>Posts.</p>', meta('blog', 1));
    case '/blogs/news/demo-article-3':
      return html('Demo Article 3', '<p>Still online.</p>', meta('article', 3));
    case '/search':
      return html('Search', '<p>Search the store.</p>');
    default:
      return null; // demo-product-2 (live!), 8, 9 and /pages/shipping answer 404.
  }
}

function startStorefront(): Promise<Server> {
  const server = createServer((req, res) => {
    const body = page((req.url ?? '/').split('?')[0] ?? '/');
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : (body ?? '<h1>Not found</h1>'));
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
}

describe('storefront ↔ admin reconciliation (P8-01)', () => {
  let t: TestApp;
  let owner: TestUser;
  let mock: MockShopify;
  let storefront: Server;
  let worker: INestApplicationContext;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    let overrides: ProviderOverrides;
    ({ mock, overrides } = await startShopifyMock(SHOP, { legacyTokens: [TOKEN] }));
    storefront = await startStorefront();
    t = await createTestApp(overrides);
    const address = storefront.address() as AddressInfo;
    worker = await createTestWorker([
      [
        CRAWLER_NETWORK_OPTIONS,
        {
          connectOverrides: {
            [SHOP]: { host: LOOPBACK, port: mock.port },
            [SITE]: { host: address.address, port: address.port },
          },
        },
      ],
    ]);
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
    await mock.close();
    await new Promise((resolve) => storefront.close(resolve));
  });

  it('reports what the storefront and the admin disagree on, with the menus', async () => {
    const project = await createProject(owner, ORIGIN);
    await owner.agent
      .post(`${API}/projects/${project.id}/store/token`)
      .set(org())
      .send({ shopDomain: SHOP, accessToken: TOKEN })
      .expect(201);
    await waitFor(async () => {
      const overview = (
        await owner.agent.get(`${API}/projects/${project.id}/store`).set(org()).expect(200)
      ).body as StoreOverviewDto;
      return overview.connection?.lastSync?.status === 'COMPLETED' ? overview : undefined;
    });

    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['CONTENT'], configuration: { includeExternalLinks: false } })
      .expect(202);
    const run = await waitFor(
      async () => {
        const detail = (
          await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()).expect(200)
        ).body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(detail.status) ? detail : undefined;
      },
      { timeoutMs: 60_000 },
    );
    expect(run.jobs.find((job) => job.jobType === 'content-linking')?.status).toBe('COMPLETED');

    const issues = await t.prisma.issue.findMany({
      where: {
        projectId: project.id,
        OR: [
          { ruleId: { startsWith: 'content.storefront.' } },
          { ruleId: { startsWith: 'content.navigation.' } },
        ],
      },
      select: { ruleId: true, entityKey: true, pageUrl: true, severity: true },
      orderBy: [{ ruleId: 'asc' }, { entityKey: 'asc' }],
    });
    expect(issues.map(({ ruleId, entityKey, severity }) => [ruleId, entityKey, severity])).toEqual([
      ['content.navigation.broken_link', gid('MenuItem', 9), 'HIGH'],
      // The draft product in the main menu, and the collection without live products.
      ['content.navigation.hidden_target', gid('MenuItem', 4), 'HIGH'],
      ['content.navigation.hidden_target', gid('MenuItem', 5), 'MEDIUM'],
      ['content.storefront.collection_shows_nothing', gid('Collection', 2), 'MEDIUM'],
      ['content.storefront.hidden_reachable', gid('Article', 3), 'MEDIUM'],
      // Product 8 is linked from every page too, but through the menu: reported once, above.
      ['content.storefront.links_to_hidden', gid('Product', 9), 'MEDIUM'],
      ['content.storefront.live_unreachable', gid('Product', 2), 'HIGH'],
    ]);
    expect(issues.find((issue) => issue.ruleId.endsWith('live_unreachable'))?.pageUrl).toBe(
      `${ORIGIN}/products/demo-product-2`,
    );

    // What the store's page says about stock goes into the inventory audit.
    const stock = await t.prisma.issue.findMany({
      where: { projectId: project.id, ruleId: 'content.inventory.stock_not_fulfillable' },
      select: { entityKey: true, detail: true },
      orderBy: { entityKey: 'asc' },
    });
    expect(stock).toEqual([
      {
        entityKey: gid('ProductVariant', 1301),
        detail: '10 available, but its page says it is sold out',
      },
      {
        entityKey: gid('ProductVariant', 701),
        detail: '5 available, none at a location that ships online orders',
      },
    ]);

    // The link graph (P8-03): records nothing links to, and the collection no menu leads to.
    const linking = await t.prisma.issue.findMany({
      where: { projectId: project.id, ruleId: { startsWith: 'content.linking.' } },
      select: { ruleId: true, entityKey: true, detail: true },
      orderBy: [{ ruleId: 'asc' }, { entityKey: 'asc' }],
    });
    expect(linking.map(({ ruleId, entityKey, detail }) => [ruleId, entityKey, detail])).toEqual([
      [
        'content.linking.collection_not_in_menu',
        'navigation:collections',
        '1 of 2 live collections are in no menu',
      ],
      [
        'content.linking.orphan',
        'orphans:article',
        '2 live articles with no links from other pages',
      ],
      ['content.linking.orphan', 'orphans:page', '1 live page with no links from other pages'],
      [
        'content.linking.orphan',
        'orphans:product',
        '9 live products with no links from other pages',
      ],
    ]);

    const results = (
      await owner.agent.get(`${API}/test-runs/${run.id}/results/CONTENT`).set(org()).expect(200)
    ).body as ModuleResultsDto;
    const facts = results.facts.find((entry) => entry.kind === 'STOREFRONT');
    expect(facts).toMatchObject({
      kind: 'STOREFRONT',
      menus: [
        { handle: 'footer', items: 3, problems: 1 },
        { handle: 'main-menu', items: 6, problems: 2 },
      ],
    });
    expect(facts?.kind === 'STOREFRONT' && facts.records[0]).toMatchObject({
      kind: 'PRODUCT',
      live: 12,
      hidden: 2,
      liveFailing: 1,
      orphans: 9,
    });
    expect(facts?.kind === 'STOREFRONT' && facts.linking).toMatchObject({
      clickDepth: [
        { kind: 'PRODUCT', counts: [3, 0, 0, 0, 0], unreachable: 0 },
        { kind: 'COLLECTION', counts: [3, 0, 0, 0, 0], unreachable: 0 },
      ],
      notInNavigation: 1,
    });
  });
});
