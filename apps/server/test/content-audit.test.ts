import type { INestApplicationContext } from '@nestjs/common';
import type {
  IssueDetailDto,
  IssueDto,
  ModuleResultsDto,
  Paginated,
  ProjectRuleDto,
  RuleCatalogDto,
  StoreOverviewDto,
  TestRunDetailDto,
} from '@qa/core';
import { MOCK_EXPECTED_CONTENT_FINDINGS, type MockShopify } from '@qa/shopify/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

const SHOP = 'content-test.myshopify.com';
const TOKEN = `shpat_${'c0ffee12'.repeat(4)}`;
/** Its storefront refuses connections, so discovery fails fast and only store data is audited. */
const SITE = 'content-store.com';

describe('Content & Store Data audit (Phase 4)', () => {
  let t: TestApp;
  let owner: TestUser;
  let mock: MockShopify;
  let worker: INestApplicationContext | undefined;
  let workerOverrides: ProviderOverrides;
  const org = (user: TestUser = owner) => ({ 'x-organization-id': user.orgId });

  beforeAll(async () => {
    let overrides: ProviderOverrides;
    ({ mock, overrides } = await startShopifyMock(SHOP, { legacyTokens: [TOKEN] }));
    workerOverrides = [
      [
        CRAWLER_NETWORK_OPTIONS,
        {
          connectOverrides: {
            [SHOP]: { host: '127.0.0.1', port: mock.port },
            [SITE]: { host: '127.0.0.1', port: 1 },
          },
        },
      ],
    ];
    t = await createTestApp(overrides);
  });
  afterAll(async () => {
    await t.close();
    await mock.close();
  });
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    worker = await createTestWorker(workerOverrides);
  });
  afterEach(async () => {
    await worker?.close();
    worker = undefined;
  });

  async function connectedProject(): Promise<string> {
    const project = await createProject(owner, `https://${SITE}`);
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
    return project.id;
  }

  async function audit(projectId: string, modules = ['CONTENT']): Promise<TestRunDetailDto> {
    const started = await owner.agent
      .post(`${API}/projects/${projectId}/test-runs`)
      .set(org())
      .send({ modules })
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

  const contentIssues = async (projectId: string) =>
    t.prisma.issue.findMany({
      where: { projectId, module: 'CONTENT' },
      select: { ruleId: true, entityKey: true, entityType: true, status: true },
    });

  it('detects every seeded defect, nothing on the clean controls, even without a crawl', async () => {
    const projectId = await connectedProject();
    const run = await audit(projectId, ['SEO', 'CONTENT']);

    // The storefront is unreachable: SEO is skipped, the store data is still audited → PARTIAL.
    expect(run.status).toBe('PARTIAL');
    const job = (type: string) => run.jobs.find((candidate) => candidate.jobType === type);
    expect(job('discovery')?.status).toBe('FAILED');
    expect(job('seo-audit')).toMatchObject({
      status: 'SKIPPED',
      result: { reason: 'DISCOVERY_FAILED' },
    });
    for (const type of [
      'product-audit',
      'inventory-audit',
      'collection-audit',
      'blog-audit',
      'media-audit',
    ]) {
      expect(job(type)?.status).toBe('COMPLETED');
    }

    // P4-10: 100% of seeded defects detected, 0 findings on the control products.
    const actual = (await contentIssues(projectId))
      .map((issue) => `${issue.ruleId} ${issue.entityType === 'GROUP' ? '*' : issue.entityKey}`)
      .sort();
    const expected = MOCK_EXPECTED_CONTENT_FINDINGS.map(([rule, key]) => `${rule} ${key}`).sort();
    expect(actual).toEqual(expected);

    const results = (
      await owner.agent.get(`${API}/test-runs/${run.id}/results/CONTENT`).set(org()).expect(200)
    ).body as ModuleResultsDto;
    expect(results.card.state).toBe('SCORED');
    expect(results.jobs.map((entry) => entry.jobType)).toEqual([
      'product-audit',
      'inventory-audit',
      'collection-audit',
      'blog-audit',
      'media-audit',
      'content-linking',
      'ai-content',
    ]);
    const products = results.facts.find((facts) => facts.kind === 'CONTENT_PRODUCTS');
    expect(products).toMatchObject({
      totalProducts: 14,
      byStatus: { ACTIVE: 13, DRAFT: 1, ARCHIVED: 0, UNLISTED: 0 },
      totalVariants: 21,
      withMultipleVariants: 7,
      publishedOnlineStore: 12,
      missingImages: 1,
      missingDescriptions: 1,
      zeroPriceProducts: 1,
      duplicateSkuProducts: 2,
      tax: { mixedProducts: 1 },
    });
    const inventory = results.facts.find((facts) => facts.kind === 'CONTENT_INVENTORY');
    expect(inventory?.kind === 'CONTENT_INVENTORY' && inventory.byLocation).toEqual([
      expect.objectContaining({ name: 'Partner fulfilment centre', levels: 2, available: 10 }),
      expect.objectContaining({ name: 'Store 1', fulfillsOnlineOrders: false, levels: 19 }),
      expect.objectContaining({ name: 'Warehouse', fulfillsOnlineOrders: true, levels: 19 }),
    ]);

    // Product findings carry the source record with a Shopify admin deep link.
    const listed = (
      await owner.agent
        .get(`${API}/issues?projectId=${projectId}&ruleId=content.product.images_missing`)
        .set(org())
        .expect(200)
    ).body as Paginated<IssueDto>;
    const detail = (
      await owner.agent.get(`${API}/issues/${listed.items[0]?.id}`).set(org()).expect(200)
    ).body as IssueDetailDto;
    expect(detail.occurrences[0]?.evidence[0]).toMatchObject({
      kind: 'record',
      source: 'Shopify Admin API',
      externalId: 'gid://shopify/Product/4',
      adminUrl: 'https://admin.shopify.com/store/content-test/products/4',
    });
  });

  it('applies project rule settings to the next audit and validates them', async () => {
    const projectId = await connectedProject();
    const catalog = (await owner.agent.get(`${API}/rules`).set(org()).expect(200))
      .body as RuleCatalogDto[];
    expect(catalog.find((rule) => rule.id === 'content.product.description_short')).toMatchObject({
      module: 'CONTENT',
      defaultEnabled: true,
      defaultOptions: { minWords: 30 },
    });
    expect(
      catalog.find((rule) => rule.id === 'content.product.barcode_missing')?.defaultEnabled,
    ).toBe(false);

    await audit(projectId);
    const shortBefore = (await contentIssues(projectId)).filter(
      (issue) => issue.ruleId === 'content.product.description_short',
    );
    expect(shortBefore).toEqual([]);

    const ruleUrl = `${API}/projects/${projectId}/rules/content.product.description_short`;
    await owner.agent
      .put(ruleUrl)
      .set(org())
      .send({ options: { minWords: 0 } })
      .expect(400);
    await owner.agent
      .put(`${API}/projects/${projectId}/rules/content.tax.non_taxable_products`)
      .set(org())
      .send({ severity: 'HIGH' })
      .expect(400);
    await owner.agent
      .put(`${API}/projects/${projectId}/rules/content.product.nope`)
      .set(org())
      .send({ enabled: false })
      .expect(404);
    const updated = (
      await owner.agent
        .put(ruleUrl)
        .set(org())
        .send({ options: { minWords: 60 } })
        .expect(200)
    ).body as ProjectRuleDto;
    expect(updated).toMatchObject({ enabled: true, effectiveOptions: { minWords: 60 } });

    // Seeded descriptions have ~45 words: every live product with one is now "short".
    await audit(projectId);
    const shortAfter = (await contentIssues(projectId)).filter(
      (issue) => issue.ruleId === 'content.product.description_short',
    );
    expect(shortAfter).toHaveLength(12);

    await owner.agent.delete(ruleUrl).set(org()).expect(204);
    const rules = (
      await owner.agent.get(`${API}/projects/${projectId}/rules`).set(org()).expect(200)
    ).body as ProjectRuleDto[];
    expect(rules.find((rule) => rule.id === 'content.product.description_short')).toMatchObject({
      override: null,
      effectiveOptions: { minWords: 30 },
    });

    // Viewers read settings but can't change them; other organizations can't see the project.
    const viewer = await registerUser(t.http, 'Viewer');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: viewer.email, role: 'VIEWER' })
      .expect(201);
    await viewer.agent.get(`${API}/projects/${projectId}/rules`).set(org()).expect(200);
    await viewer.agent.put(ruleUrl).set(org()).send({ enabled: false }).expect(403);
    const stranger = await registerUser(t.http, 'Stranger');
    await stranger.agent.get(`${API}/projects/${projectId}/rules`).set(org(stranger)).expect(404);
  });

  it('exports store data and issues as streamed CSV', async () => {
    const projectId = await connectedProject();
    await audit(projectId);
    const csv = async (path: string) => {
      const response = await owner.agent.get(`${API}${path}`).set(org()).buffer(true).expect(200);
      expect(response.headers['content-type']).toContain('text/csv');
      return String(response.text).trimEnd().split('\r\n');
    };

    const products = await csv(`/projects/${projectId}/store/export/products`);
    expect(products[0]).toBe(
      'product_id,title,handle,status,vendor,product_type,category,tags,variants,media,published_on,seo_title,seo_description,online_store_url,admin_url,updated_at',
    );
    expect(products).toHaveLength(15);
    expect((await csv(`/projects/${projectId}/store/export/variants`)).length).toBe(22);
    const inventory = await csv(`/projects/${projectId}/store/export/inventory`);
    expect(inventory).toHaveLength(41);
    expect(inventory.some((line) => line.includes(',Store 1,true,-3,0,3,0,'))).toBe(true);
    expect((await csv(`/projects/${projectId}/store/export/collections`)).length).toBe(4);
    expect((await csv(`/projects/${projectId}/store/export/articles`)).length).toBe(4);

    const issues = await csv(`/issues/export?projectId=${projectId}&module=CONTENT`);
    expect(issues).toHaveLength(MOCK_EXPECTED_CONTENT_FINDINGS.length + 1);

    await owner.agent
      .get(`${API}/projects/${projectId}/store/export/orders`)
      .set(org())
      .expect(400);
    const stranger = await registerUser(t.http, 'Stranger');
    await stranger.agent
      .get(`${API}/projects/${projectId}/store/export/products`)
      .set(org(stranger))
      .expect(404);
  });
});
