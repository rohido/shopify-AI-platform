import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { StoreOverviewDto, TestRunDetailDto } from '@qa/core';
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

const SHOP = 'patterns-test.myshopify.com';
const TOKEN = `shpat_${'9a8b7c6d'.repeat(4)}`;
const SITE = 'patterns-store.com';
const ORIGIN = `http://${SITE}`;
/** Test servers bind to IPv4 loopback only; the crawler reaches them through connect overrides. */
const LOOPBACK = '127.0.0.1';

const url = (path: string) => new URL(path, ORIGIN).href;

function html(
  path: string,
  title: string,
  options: {
    canonical?: string;
    robots?: string;
    alternates?: [string, string][];
    body?: string;
  } = {},
): string {
  const canonical = options.canonical ?? url(path);
  const alternates = (options.alternates ?? [])
    .map(([lang, href]) => `<link rel="alternate" hreflang="${lang}" href="${url(href)}">`)
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Patterns Store</title><meta name="description" content="${title} at Patterns Store with free shipping and easy returns.">
<link rel="canonical" href="${canonical}">${options.robots ? `<meta name="robots" content="${options.robots}">` : ''}${alternates}</head>
<body><main><h1>${title}</h1>${options.body ?? ''}</main></body></html>`;
}

const ALTERNATES: [string, string][] = [
  ['en', '/'],
  ['fr', '/fr/'],
  ['de', '/de/'],
];

/** Every page carries one Shopify URL-pattern mistake (or none, for the controls). */
function page(path: string): string | null {
  switch (path) {
    case '/':
      return html('/', 'Home', {
        alternates: ALTERNATES,
        body: [
          '/collections/shirts/products/tee',
          '/products/tee?variant=2',
          '/collections/shirts?page=2',
          '/collections/shirts/linen',
          '/search?q=tee',
          '/collections/all',
          '/collections/shirts',
          '/fr/',
          '/de/',
        ]
          .map((href) => `<a href="${href}">${href}</a>`)
          .join(''),
      });
    case '/collections/shirts/products/tee':
      return html(path, 'Tee'); // canonical stays collection-scoped
    case '/products/tee':
      return html(path, 'Tee');
    case '/collections/shirts':
      return html(path, 'Shirts');
    case '/collections/shirts/linen':
      return html(path, 'Linen shirts');
    case '/collections/all':
      return html(path, 'All products');
    case '/fr/':
      return html(path, 'Accueil', { alternates: [['fr', '/fr/']] }); // no way back to /
    default:
      return null;
  }
}

/** Pages addressed with a query string (the router above only sees paths). */
function pageWithQuery(path: string, query: URLSearchParams): string | null {
  if (path === '/products/tee' && query.get('variant') === '2') {
    return html('/products/tee?variant=2', 'Tee', { canonical: url('/products/tee?variant=2') });
  }
  if (path === '/collections/shirts' && query.get('page') === '2') {
    return html('/collections/shirts?page=2', 'Shirts page 2', {
      canonical: url('/collections/shirts'),
    });
  }
  if (path === '/search') {
    return html(`/search?q=${query.get('q') ?? ''}`, 'Search');
  }
  return null;
}

function startStorefront(): Promise<Server> {
  const server = createServer((req, res) => {
    const requested = new URL(req.url ?? '/', ORIGIN);
    const body =
      (requested.search ? pageWithQuery(requested.pathname, requested.searchParams) : null) ??
      page(requested.pathname);
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : (body ?? 'Not found'));
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
}

describe('Shopify SEO and hreflang audit (P7-02)', () => {
  let t: TestApp;
  let owner: TestUser;
  let mock: MockShopify;
  let storefront: Server;
  let worker: INestApplicationContext;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    let overrides: ProviderOverrides;
    // The myshopify.com domain answers with a temporary redirect to the store.
    ({ mock, overrides } = await startShopifyMock(SHOP, {
      legacyTokens: [TOKEN],
      storefront: { status: 302, location: url('/') },
    }));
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

  it('flags each Shopify URL pattern, hreflang problem and the platform domain redirect', async () => {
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
      .send({ modules: ['SEO'], configuration: { includeExternalLinks: false } })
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
    expect(run.status).toBe('COMPLETED');

    const issues = await t.prisma.issue.findMany({
      where: {
        projectId: project.id,
        OR: [
          { ruleId: { startsWith: 'seo.shopify.' } },
          { ruleId: { startsWith: 'seo.hreflang.' } },
        ],
      },
      select: { ruleId: true, pageUrl: true, detail: true, severity: true },
      orderBy: [{ ruleId: 'asc' }],
    });
    expect(issues.map(({ ruleId, pageUrl }) => [ruleId, pageUrl])).toEqual([
      ['seo.hreflang.broken_target', url('/')],
      ['seo.hreflang.missing_return', url('/')],
      ['seo.hreflang.x_default_missing', null],
      ['seo.shopify.collection_product_canonical', url('/collections/shirts/products/tee')],
      ['seo.shopify.collection_scoped_links', null],
      ['seo.shopify.collections_all_indexable', url('/collections/all')],
      ['seo.shopify.faceted_url_indexable', url('/collections/shirts/linen')],
      ['seo.shopify.pagination_canonical', url('/collections/shirts?page=2')],
      ['seo.shopify.platform_domain_redirect', null],
      ['seo.shopify.search_indexable', url('/search?q=tee')],
      ['seo.shopify.variant_canonical', url('/products/tee?variant=2')],
    ]);
    expect(
      issues.find((issue) => issue.ruleId === 'seo.shopify.platform_domain_redirect'),
    ).toMatchObject({
      severity: 'MEDIUM',
      detail: 'Temporary redirect (HTTP 302)',
    });
    expect(issues.find((issue) => issue.ruleId === 'seo.hreflang.broken_target')?.detail).toBe(
      `de → ${url('/de/')}: HTTP 404`,
    );
  });
});
