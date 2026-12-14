import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import {
  completion,
  exampleOf,
  type MockAi,
  type MockAiRequest,
  startMockAi,
} from '@qa/ai/testing';
import type { LinkSuggestionDto, StoreOverviewDto, TestRunDetailDto } from '@qa/core';
import type { CatalogRecord, StorefrontAuditInput } from '@qa/engine';
import { createMockCatalog, type MockShopify } from '@qa/shopify/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import { AiService } from '../src/modules/ai/ai.service.js';
import { AiBudgetService } from '../src/modules/ai/ai-budget.service.js';
import { AiGatewayService } from '../src/modules/ai/ai-gateway.service.js';
import { LinkSuggestionService } from '../src/modules/ai/link-suggestion.service.js';
import { startShopifyMock } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const SHOP = 'ai-links-test.myshopify.com';
const TOKEN = `shpat_${'11ec0ffe'.repeat(4)}`;
const SITE = 'ai-links-store.com';
const ORIGIN = `http://${SITE}`;
const AI_KEY = 'sk-ai-links-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';
/** Test servers bind to IPv4 loopback only; the crawler reaches them through connect overrides. */
const LOOPBACK = '127.0.0.1';
const COTTON_ID = 'gid://shopify/Collection/4';
const COTTON_PATH = '/collections/organic-cotton';

/** The mock store plus an Organic Cotton collection, which its product descriptions mention. */
function catalogue() {
  const catalog = createMockCatalog();
  const updatedAt = '2026-11-02T00:00:00.000Z';
  catalog.collections.push({
    updatedAt,
    lines: [
      {
        id: COTTON_ID,
        title: 'Organic Cotton',
        handle: 'organic-cotton',
        descriptionHtml: '<p>Pieces made from organic cotton.</p>',
        updatedAt,
        sortOrder: 'BEST_SELLING',
        templateSuffix: null,
        image: null,
        seo: { title: null, description: null },
        ruleSet: null,
      },
      {
        isPublished: true,
        publishDate: updatedAt,
        publication: { id: 'gid://shopify/Publication/1', catalog: { title: 'Online Store' } },
        __parentId: COTTON_ID,
      },
    ],
  });
  return catalog;
}

/** The storefront: a home page that links to none of the store's records. */
function startStorefront(): Promise<Server> {
  const home =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title></head>' +
    '<body><main><h1>Home</h1><p>Welcome.</p></main></body></html>';
  const server = createServer((req, res) => {
    const found = (req.url ?? '/').split('?')[0] === '/';
    res.writeHead(found ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : found ? home : '<h1>Not found</h1>');
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
}

const COTTON: CatalogRecord = {
  kind: 'COLLECTION',
  externalId: COTTON_ID,
  storefrontId: '4',
  title: 'Organic Cotton',
  handle: 'organic-cotton',
  blogHandle: null,
  hiddenBecause: null,
  listed: true,
  adminUrl: null,
  liveProducts: 0,
  purchasableProducts: 0,
};
/** A finished crawl of the home page; the collection is an orphan unless it links there. */
const storefront = (homeLinks: string[]): StorefrontAuditInput => ({
  origin: ORIGIN,
  siteHosts: [SITE],
  crawlComplete: true,
  source: 'Shopify Admin API',
  records: [COTTON],
  pages: [
    {
      url: `${ORIGIN}/`,
      finalUrl: null,
      status: 200,
      resource: null,
      links: homeLinks.map((path) => ({ url: `${ORIGIN}${path}`, text: path })),
    },
  ],
  menus: [],
});

const schemaName = (request: MockAiRequest) =>
  (request.body.response_format as { json_schema?: { name?: string } } | undefined)?.json_schema
    ?.name;

/**
 * Links "organic cotton" in the first Organic Cotton candidate, and adds an unknown candidate and
 * a made-up anchor; anything else (content review, summary) gets the least its schema allows.
 */
function reply(request: MockAiRequest) {
  if (schemaName(request) !== 'link_suggestions') {
    const format = request.body.response_format as { json_schema?: { schema?: unknown } };
    return completion(exampleOf(format.json_schema?.schema));
  }
  const input = (request.body.messages as { content: string }[])[1]?.content ?? '';
  const first = /Collection "Organic Cotton"[^\n]*\n- (c\d+):/.exec(input)?.[1] ?? 'c1';
  return completion({
    links: [
      { candidateId: first, anchorText: 'organic cotton', reason: 'Readers see the fabric' },
      { candidateId: 'c99', anchorText: 'organic cotton', reason: 'Unknown candidate' },
      { candidateId: first, anchorText: 'silk scarves', reason: 'Not in the passage' },
    ],
  });
}

describe('internal-linking suggestions (P12-03)', () => {
  let t: TestApp;
  let shopify: MockShopify;
  let site: Server;
  let ai: MockAi;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let projectId: string;
  let links: LinkSuggestionService;
  const org = (user: TestUser = owner) => ({ 'x-organization-id': user.orgId });
  const listed = async (user: TestUser = owner) =>
    (
      await user.agent
        .get(`${API}/projects/${projectId}/link-suggestions`)
        .set(org(user))
        .expect(200)
    ).body as LinkSuggestionDto[];
  const linkRequests = () =>
    ai.requests().filter((request) => schemaName(request) === 'link_suggestions').length;

  beforeAll(async () => {
    ({ mock: shopify } = await startShopifyMock(SHOP, {
      legacyTokens: [TOKEN],
      catalog: catalogue(),
    }));
    site = await startStorefront();
    ai = await startMockAi({ apiKey: AI_KEY, publicHost: AI_HOST });
    const address = site.address() as AddressInfo;
    const network = {
      connectOverrides: {
        [SHOP]: { host: LOOPBACK, port: shopify.port },
        [SITE]: { host: address.address, port: address.port },
        [AI_HOST]: { host: ai.address, port: ai.port },
      },
    };
    const config = testConfig({ AI_API_KEY: AI_KEY, AI_BASE_URL: ai.baseUrl });
    t = await createTestApp([[CRAWLER_NETWORK_OPTIONS, network]]);
    await resetState(t);
    worker = await createTestWorker([
      [CRAWLER_NETWORK_OPTIONS, network],
      [APP_CONFIG, config],
    ]);
    owner = await registerUser(t.http, 'Owner');
    projectId = (await createProject(owner, ORIGIN)).id;
    await owner.agent
      .post(`${API}/projects/${projectId}/store/token`)
      .set(org())
      .send({ shopDomain: SHOP, accessToken: TOKEN })
      .expect(201);
    await waitFor(async () => {
      const overview = (
        await owner.agent.get(`${API}/projects/${projectId}/store`).set(org()).expect(200)
      ).body as StoreOverviewDto;
      return overview.connection?.lastSync?.status === 'COMPLETED' ? overview : undefined;
    });
    links = new LinkSuggestionService(
      config,
      t.prisma,
      new AiGatewayService(
        config,
        new AiService(config, network),
        new AiBudgetService(config, t.prisma),
        t.prisma,
      ),
    );
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await shopify?.close();
    await ai?.close();
    await new Promise((resolve) => site?.close(resolve));
  });

  const scope = () => ({ organizationId: owner.orgId, projectId, testRunId: null });

  it('suggests links to a record nothing links to, from passages of the store’s own texts', async () => {
    ai.queue(reply);
    expect(await links.suggest(storefront([]), scope())).toBe(1);
    const messages = (ai.requests()[0]?.body.messages ?? []) as { content: string }[];
    expect(messages[1]?.content).toContain(
      `Collection "Organic Cotton" (${COTTON_PATH}) — no page links to it`,
    );
    const [suggestion, ...rest] = await listed();
    expect(rest).toEqual([]);
    expect(suggestion).toMatchObject({
      target: { kind: 'COLLECTION', title: 'Organic Cotton', path: COTTON_PATH },
      anchorText: 'organic cotton',
      reason: 'Readers see the fabric',
      status: 'OPEN',
      model: 'qwen3.7-flash',
    });
    expect(suggestion?.excerpt.toLowerCase()).toContain('organic cotton');
    // A project that turned the orphan check off gets no suggestions for orphans.
    expect(
      await links.suggest(storefront([]), scope(), {
        'content.linking.orphan': { enabled: false },
      }),
    ).toBe(0);
    expect(await listed()).toEqual([]);
  });

  it('lets members decide, keeps decisions, and clears accepted ideas once the link is in', async () => {
    ai.queue(reply);
    await links.suggest(storefront([]), scope());
    const [first] = await listed();
    if (!first) {
      throw new Error('no suggestion');
    }
    const viewer = await registerUser(t.http, 'Viewer');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: viewer.email, role: 'VIEWER' })
      .expect(201);
    const decide = (id: string, status: string, user: TestUser = owner) =>
      user.agent
        .patch(`${API}/projects/${projectId}/link-suggestions/${id}`)
        .set(org(owner))
        .send({ status });
    await decide(first.id, 'DISMISSED', viewer).expect(403);
    expect((await decide(first.id, 'DISMISSED').expect(200)).body).toMatchObject({
      status: 'DISMISSED',
    });
    const stranger = await registerUser(t.http, 'Stranger');
    await stranger.agent
      .get(`${API}/projects/${projectId}/link-suggestions`)
      .set(org(stranger))
      .expect(404);

    // The next audit leaves the dismissed passage out and suggests another one.
    ai.queue(reply);
    expect(await links.suggest(storefront([]), scope())).toBe(1);
    const [second, dismissed] = await listed();
    expect(dismissed).toMatchObject({ id: first.id, status: 'DISMISSED' });
    if (!second || second.source.path === first.source.path) {
      throw new Error('no new passage');
    }
    await decide(second.id, 'ACCEPTED').expect(200);

    // The merchant adds the link to that text: the accepted idea is done and goes.
    const handle = second.source.path.split('/').pop() ?? '';
    const product = await t.prisma.product.findFirstOrThrow({ where: { projectId, handle } });
    await t.prisma.product.update({
      where: { id: product.id },
      data: {
        descriptionHtml: `${product.descriptionHtml}<p><a href="${COTTON_PATH}">Shop organic cotton</a></p>`,
      },
    });
    ai.queue(reply);
    await links.suggest(storefront([]), scope());
    const after = await listed();
    expect(after.map((entry) => entry.status)).toEqual(['OPEN', 'DISMISSED']);
    expect(after.map((entry) => entry.source.path)).not.toContain(second.source.path);

    // Then the collection gets linked from the home page: open ideas go, the dismissal stays.
    expect(await links.suggest(storefront([COTTON_PATH]), scope())).toBe(0);
    expect((await listed()).map((entry) => entry.id)).toEqual([first.id]);
  });

  it('suggests links after an audit’s storefront check, for what its crawl found unlinked', async () => {
    const before = linkRequests();
    ai.queue(...Array.from({ length: 100 }, () => reply));
    const started = await owner.agent
      .post(`${API}/projects/${projectId}/test-runs`)
      .set(org())
      .send({ modules: ['CONTENT'] })
      .expect(202);
    const run = await waitFor(
      async () => {
        const detail = (
          await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()).expect(200)
        ).body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(detail.status) ? detail : undefined;
      },
      { timeoutMs: 90_000 },
    );
    expect(run.jobs.find((job) => job.jobType === 'content-linking')?.status).toBe('COMPLETED');
    expect(linkRequests()).toBe(before + 1);
    const made = await t.prisma.linkSuggestion.findMany({
      where: { projectId, testRunId: run.id },
      select: { targetPath: true, anchorText: true, status: true },
    });
    expect(made).toEqual([
      { targetPath: COTTON_PATH, anchorText: 'organic cotton', status: 'OPEN' },
    ]);
  });
});
