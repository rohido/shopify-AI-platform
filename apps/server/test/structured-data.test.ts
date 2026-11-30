import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { PageSnapshotMetadata, SeoFacts, StoreOverviewDto, TestRunDetailDto } from '@qa/core';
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

const SHOP = 'schema-test.myshopify.com';
const TOKEN = `shpat_${'5c4e3a11'.repeat(4)}`;
const SITE = 'schema-store.com';
const ORIGIN = `http://${SITE}`;
/** schema.org vocabulary base (a standard identifier) and the catalogue's image host (test data). */
const SCHEMA_ORG = 'https://schema.org';
const CDN = 'https://cdn.example';
/** Test servers bind to IPv4 loopback only; the crawler reaches them through connect overrides. */
const LOOPBACK = '127.0.0.1';

/** Mutable storefront state: the price the theme prints for Demo Product 2 “Large”. */
const state = { largePrice: '19.99' };

const ld = (value: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

function html(path: string, title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Schema Store</title><meta name="description" content="${title} at Schema Store, with free shipping and easy returns.">
<link rel="canonical" href="${ORIGIN}${path}"></head>
<body><main><h1>${title}</h1>${body}</main></body></html>`;
}

const offer = (variant: number, price: string, availability = 'InStock') => ({
  '@type': 'Offer',
  price,
  priceCurrency: 'USD',
  availability: `${SCHEMA_ORG}/${availability}`,
  url: `${ORIGIN}/products/demo-product-${Math.floor(variant / 100)}?variant=${variant}`,
});

function page(path: string): string | null {
  switch (path) {
    case '/':
      return html(
        '/',
        'Home',
        `<a href="/products/demo-product-1">One</a><a href="/products/demo-product-2">Two</a>
<a href="/products/demo-product-3">Three</a><a href="/products/not-in-admin">Gone</a>
<a href="/blogs/news/care">Care</a>
${ld({ '@context': SCHEMA_ORG, '@type': 'Organization', name: 'Schema Store', url: `${ORIGIN}/` })}`,
      );
    case '/products/demo-product-2':
      return html(
        path,
        'Demo Product 2',
        ld({
          '@context': SCHEMA_ORG,
          '@type': 'ProductGroup',
          name: 'Demo Product 2',
          image: `${CDN}/demo-2.jpg`,
          description: 'Two sizes.',
          brand: { '@type': 'Brand', name: 'Demo Co' },
          hasVariant: [
            { '@type': 'Product', sku: 'SKU-201', offers: offer(201, '24.00') },
            { '@type': 'Product', sku: 'SKU-202', offers: offer(202, state.largePrice) },
          ],
        }) +
          ld({
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Home', item: `${ORIGIN}/` },
              { '@type': 'ListItem', position: 3, name: 'Demo Product 2' },
            ],
          }),
      );
    case '/products/demo-product-1':
      // Inventory isn't tracked for this product in the admin: it can always be bought.
      return html(
        path,
        'Demo Product 1',
        ld({
          '@type': 'Product',
          name: 'Demo Product 1',
          image: `${CDN}/demo-1.jpg`,
          description: 'One size.',
          brand: 'Demo Co',
          sku: 'SKU-101',
          offers: offer(101, '24.00', 'OutOfStock'),
        }),
      );
    case '/products/demo-product-3':
      return html(
        path,
        'Demo Product 3',
        `<div itemscope itemtype="${SCHEMA_ORG}/Product">
<span itemprop="name">Demo Product 3</span><img itemprop="image" src="${CDN}/demo-3.jpg" alt="Demo Product 3">
<meta itemprop="sku" content="SKU-301"><meta itemprop="description" content="Clean control.">
<div itemprop="brand" itemscope itemtype="${SCHEMA_ORG}/Brand"><meta itemprop="name" content="Demo Co"></div>
<div itemprop="offers" itemscope itemtype="${SCHEMA_ORG}/Offer">
<meta itemprop="price" content="24.00"><meta itemprop="priceCurrency" content="USD">
<link itemprop="availability" href="${SCHEMA_ORG}/InStock"></div></div>`,
      );
    case '/products/not-in-admin':
      return html(
        path,
        'Old Product',
        ld({
          '@type': 'Product',
          name: 'Old Product',
          image: `${CDN}/old.jpg`,
          description: 'Not in the catalogue.',
          brand: 'Demo Co',
          sku: 'OLD-1',
          offers: {
            '@type': 'Offer',
            price: '5.00',
            priceCurrency: 'USD',
            availability: `${SCHEMA_ORG}/InStock`,
          },
        }),
      );
    case '/blogs/news/care':
      return html(
        path,
        'Care guide',
        `${ld({ '@type': 'BlogPosting', headline: 'Care guide', datePublished: '2026-11-01' })}
<script type="application/ld+json">{ "@type": "WebPage", }</script>`,
      );
    default:
      return null;
  }
}

function startStorefront(): Promise<Server> {
  const server = createServer((req, res) => {
    const body = page((req.url ?? '/').split('?')[0] ?? '/');
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : (body ?? 'Not found'));
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
}

describe('structured data audit (P7-01)', () => {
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
    worker = await createTestWorker([
      [
        CRAWLER_NETWORK_OPTIONS,
        {
          connectOverrides: {
            [SHOP]: { host: LOOPBACK, port: mock.port },
            [SITE]: {
              host: (storefront.address() as AddressInfo).address,
              port: (storefront.address() as AddressInfo).port,
            },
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

  async function audit(projectId: string): Promise<TestRunDetailDto> {
    const started = await owner.agent
      .post(`${API}/projects/${projectId}/test-runs`)
      .set(org())
      .send({ modules: ['SEO'], configuration: { includeExternalLinks: false } })
      .expect(202);
    return waitFor(
      async () => {
        const run = (
          await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()).expect(200)
        ).body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(run.status) ? run : undefined;
      },
      { timeoutMs: 60_000 },
    );
  }

  const schemaIssues = (projectId: string) =>
    t.prisma.issue.findMany({
      where: { projectId, ruleId: { startsWith: 'seo.schema.' } },
      select: { ruleId: true, pageUrl: true, status: true, id: true },
      orderBy: [{ ruleId: 'asc' }, { pageUrl: 'asc' }],
    });

  it('checks markup and cross-checks prices and stock with the synced catalogue', async () => {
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

    const run = await audit(project.id);
    expect(run.status).toBe('COMPLETED');
    expect(
      (await schemaIssues(project.id)).map(({ ruleId, pageUrl }) => [ruleId, pageUrl]),
    ).toEqual([
      ['seo.schema.article_incomplete', `${ORIGIN}/blogs/news/care`],
      ['seo.schema.availability_mismatch', `${ORIGIN}/products/demo-product-1`],
      ['seo.schema.breadcrumb_invalid', `${ORIGIN}/products/demo-product-2`],
      ['seo.schema.invalid_json', `${ORIGIN}/blogs/news/care`],
      ['seo.schema.price_mismatch', `${ORIGIN}/products/demo-product-2`],
    ]);

    const evidence = async (ruleId: string) => {
      const occurrence = await t.prisma.issueOccurrence.findFirstOrThrow({
        where: { testRunId: run.id, issue: { ruleId } },
        select: { evidence: true },
      });
      return occurrence.evidence as { kind: string; rows?: string[][]; externalId?: string }[];
    };
    const price = await evidence('seo.schema.price_mismatch');
    expect(price.find((item) => item.kind === 'table')?.rows).toEqual([
      ['Large', '19.99 USD', '24.00 USD'],
    ]);
    expect(price.find((item) => item.kind === 'record')?.externalId).toBe(
      'gid://shopify/Product/2',
    );
    expect(
      (await evidence('seo.schema.availability_mismatch')).find((item) => item.kind === 'table')
        ?.rows,
    ).toEqual([
      ['Default Title', 'OutOfStock', 'always purchasable (not tracked or overselling allowed)'],
    ]);

    // Microdata is read like JSON-LD.
    const snapshot = await t.prisma.pageSnapshot.findFirstOrThrow({
      where: { testRunId: run.id, page: { url: `${ORIGIN}/products/demo-product-3` } },
      select: { metadata: true },
    });
    expect(
      (snapshot.metadata as unknown as PageSnapshotMetadata).structuredData?.products,
    ).toMatchObject([
      {
        source: 'MICRODATA',
        name: 'Demo Product 3',
        offers: [{ price: '24.00', availability: 'InStock' }],
      },
    ]);

    const job = await t.prisma.testJob.findFirstOrThrow({
      where: { testRunId: run.id, jobType: 'seo-audit' },
      select: { result: true },
    });
    expect((job.result as { facts: SeoFacts }).facts.structuredData).toMatchObject({
      productPages: 4,
      productPagesWithSchema: 4,
      invalidBlocks: 1,
      storeCrossCheck: true,
    });

    // The theme fixes the price: the next audit verifies the fix and nothing else changes.
    state.largePrice = '24.00';
    await audit(project.id);
    const after = await schemaIssues(project.id);
    expect(after.find((issue) => issue.ruleId === 'seo.schema.price_mismatch')?.status).toBe(
      'VERIFIED',
    );
    expect(after.filter((issue) => issue.status === 'OPEN').map((issue) => issue.ruleId)).toEqual([
      'seo.schema.article_incomplete',
      'seo.schema.availability_mismatch',
      'seo.schema.breadcrumb_invalid',
      'seo.schema.invalid_json',
    ]);
  });
});
