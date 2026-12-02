import type { INestApplicationContext } from '@nestjs/common';
import type { ModuleResultsDto, StoreOverviewDto, TestRunDetailDto } from '@qa/core';
import { createMockCatalog, type MockShopify } from '@qa/shopify/testing';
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

const SHOP = 'collections-test.myshopify.com';
const TOKEN = `shpat_${'5a1e5a1e'.repeat(4)}`;
/** Its storefront refuses connections: only store data is audited. */
const SITE = 'collections-store.com';
const gid = (type: string, id: number) => `gid://shopify/${type}/${id}`;

/**
 * The default mock catalogue with two seeded collection problems (P8-02): On Sale (products tagged
 * “sale”) lost Demo Product 12 from its members, and a new Sales collection asks for a “sales” tag
 * no product has.
 */
function catalogue() {
  const catalog = createMockCatalog();
  const onSale = catalog.collections[1];
  if (onSale) {
    onSale.lines = onSale.lines.filter((line) => line.id !== gid('Product', 12));
  }
  const updatedAt = '2026-11-02T00:00:00.000Z';
  catalog.collections.push({
    updatedAt,
    lines: [
      {
        id: gid('Collection', 4),
        title: 'Sales',
        handle: 'sales',
        descriptionHtml: '<p>Everything on sale.</p>',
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
        publication: { id: gid('Publication', 1), catalog: { title: 'Online Store' } },
        __parentId: gid('Collection', 4),
      },
    ],
  });
  const none = { pageInfo: { hasNextPage: false }, nodes: [] };
  catalog.collectionSources = {
    [gid('Collection', 4)]: [
      {
        __typename: 'CollectionConditionsSource',
        id: gid('CollectionSource', 4),
        targetType: 'PRODUCTS',
        inclusion: {
          matchType: 'ALL',
          conditions: [
            {
              __typename: 'CollectionSourceInclusionConditionProductTag',
              tagRelation: 'TAGGED_WITH',
              values: ['sales'],
              matchType: 'ANY',
            },
          ],
          selections: none,
        },
        exclusion: { matchType: null, conditions: [], selections: none },
      },
    ],
  };
  return catalog;
}

describe('automated collection conditions (P8-02)', () => {
  let t: TestApp;
  let owner: TestUser;
  let mock: MockShopify;
  let worker: INestApplicationContext;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    let overrides: ProviderOverrides;
    ({ mock, overrides } = await startShopifyMock(SHOP, {
      legacyTokens: [TOKEN],
      catalog: catalogue(),
    }));
    t = await createTestApp(overrides);
    worker = await createTestWorker([
      [
        CRAWLER_NETWORK_OPTIONS,
        {
          connectOverrides: {
            [SHOP]: { host: '127.0.0.1', port: mock.port },
            [SITE]: { host: '127.0.0.1', port: 1 },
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
  });

  it('works out each automated collection from its conditions and reports what disagrees', async () => {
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
    // The sync stored the sources and typed the collections from them.
    const stored = await t.prisma.collection.findMany({
      where: { projectId: project.id },
      select: { handle: true, collectionType: true, sources: true },
      orderBy: { handle: 'asc' },
    });
    expect(stored.map(({ handle, collectionType }) => [handle, collectionType])).toEqual([
      ['empty-collection', 'MANUAL'],
      ['featured', 'MANUAL'],
      ['on-sale', 'SMART'],
      ['sales', 'SMART'],
    ]);
    expect(stored.every((row) => Array.isArray(row.sources))).toBe(true);

    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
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
      { timeoutMs: 60_000 },
    );

    const issues = await t.prisma.issue.findMany({
      where: {
        projectId: project.id,
        ruleId: {
          in: [
            'content.collection.condition_matches_nothing',
            'content.collection.membership_mismatch',
          ],
        },
      },
      select: { ruleId: true, entityKey: true, detail: true },
      orderBy: { ruleId: 'asc' },
    });
    expect(issues.map(({ ruleId, entityKey, detail }) => [ruleId, entityKey, detail])).toEqual([
      [
        'content.collection.condition_matches_nothing',
        gid('Collection', 4),
        'Product tag is “sales” matches no product — did you mean “sale”?',
      ],
      [
        'content.collection.membership_mismatch',
        gid('Collection', 2),
        '1 matching product not in it',
      ],
    ]);

    const results = (
      await owner.agent.get(`${API}/test-runs/${run.id}/results/CONTENT`).set(org()).expect(200)
    ).body as ModuleResultsDto;
    expect(results.facts.find((facts) => facts.kind === 'CONTENT_COLLECTIONS')).toMatchObject({
      automated: 2,
      membershipChecked: 2,
      membershipNotChecked: 0,
    });
  });
});
