import type { INestApplicationContext } from '@nestjs/common';
import { completion, type MockAi, type MockAiRequest, startMockAi } from '@qa/ai/testing';
import type { ContentAiFacts, StoreOverviewDto, TestRunDetailDto } from '@qa/core';
import type { MockShopify } from '@qa/shopify/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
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

const SHOP = 'ai-content-test.myshopify.com';
const TOKEN = `shpat_${'a1c0ffee'.repeat(4)}`;
/** Its storefront refuses connections: only the store data is audited. */
const SITE = 'ai-content-store.com';
const AI_KEY = 'sk-ai-content-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';
/** The mock store's product 2 gives a length whose inches don't match its centimetres. */
const MIXED_UNITS = '70 cm (24 in)';

describe('AI content review in audits (P12-03)', () => {
  let t: TestApp;
  let shopify: MockShopify;
  let ai: MockAi;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let projectId: string;
  const org = () => ({ 'x-organization-id': owner.orgId });

  /** A careful model on product 2, an inventive one on product 1, nothing to say elsewhere. */
  const answer = (request: MockAiRequest) => {
    const input = (request.body.messages as { content: string }[])[1]?.content ?? '';
    const issue = (type: string, quote: string) => ({
      type,
      quote,
      explanation: `${type} found`,
      suggestion: null,
      confidence: 0.85,
    });
    if (input.includes(MIXED_UNITS)) {
      return completion({ issues: [issue('UNIT_INCONSISTENCY', MIXED_UNITS)] });
    }
    if (input.includes('Demo product 1 is')) {
      return completion({ issues: [issue('GRAMMAR', 'definately')] });
    }
    return completion({ issues: [] });
  };

  beforeAll(async () => {
    ({ mock: shopify } = await startShopifyMock(SHOP, { legacyTokens: [TOKEN] }));
    ai = await startMockAi({ apiKey: AI_KEY, publicHost: AI_HOST });
    const network = {
      connectOverrides: {
        [SHOP]: { host: '127.0.0.1', port: shopify.port },
        [SITE]: { host: '127.0.0.1', port: 1 },
        [AI_HOST]: { host: ai.address, port: ai.port },
      },
    };
    t = await createTestApp([[CRAWLER_NETWORK_OPTIONS, network]]);
    await resetState(t);
    worker = await createTestWorker([
      [CRAWLER_NETWORK_OPTIONS, network],
      [APP_CONFIG, testConfig({ AI_API_KEY: AI_KEY, AI_BASE_URL: ai.baseUrl })],
    ]);
    owner = await registerUser(t.http, 'Owner');
    const project = await createProject(owner, `https://${SITE}`);
    projectId = project.id;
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
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await shopify?.close();
    await ai?.close();
  });

  async function audit(configuration: Record<string, unknown> = {}): Promise<TestRunDetailDto> {
    const started = await owner.agent
      .post(`${API}/projects/${projectId}/test-runs`)
      .set(org())
      .send({ modules: ['CONTENT'], configuration })
      .expect(202);
    return waitFor(
      async () => {
        const run = (
          await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()).expect(200)
        ).body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(run.status) ? run : undefined;
      },
      { timeoutMs: 90_000 },
    );
  }
  /** Content review requests only: each finished audit also asks for its summary (D-066). */
  const reviewRequests = () =>
    ai
      .requests()
      .filter(
        (request) =>
          (request.body.response_format as { json_schema?: { name?: string } } | undefined)
            ?.json_schema?.name === 'content_quality',
      ).length;
  const aiJob = (run: TestRunDetailDto) => run.jobs.find((job) => job.jobType === 'ai-content');
  const factsOf = async (run: TestRunDetailDto) => {
    const results = await owner.agent
      .get(`${API}/test-runs/${run.id}/results/CONTENT`)
      .set(org())
      .expect(200);
    return (results.body.facts as { kind: string }[]).find(
      (facts) => facts.kind === 'CONTENT_AI',
    ) as ContentAiFacts | undefined;
  };
  const aiIssues = () =>
    t.prisma.issue.findMany({
      where: { projectId, ruleId: { startsWith: 'content.ai.' } },
      select: { ruleId: true, title: true, status: true, severity: true, findingType: true },
    });

  it('reviews the store’s texts, keeps what the text backs up and holds unpublished ones back', async () => {
    ai.queue(...Array.from({ length: 200 }, () => answer));
    const run = await audit();
    expect(aiJob(run)?.status).toBe('COMPLETED');
    const facts = await factsOf(run);
    expect(facts).toMatchObject({ fromCache: 0, withIssues: 1, issues: 1 });
    expect(facts?.reviewed).toBe(reviewRequests());
    // Product 9 isn't on the online store and the last article is a draft: admin-only data.
    expect(facts?.unreviewed).toEqual([{ reason: 'PRIVATE_DATA', count: 2 }]);
    expect(await aiIssues()).toEqual([
      {
        ruleId: 'content.ai.product_unit_inconsistency',
        title: 'Product description mixes up units — Demo Product 2',
        status: 'OPEN',
        severity: 'LOW',
        findingType: 'WARNING',
      },
    ]);
    // AI findings never move the module's score: the deterministic content checks decide it.
    const summaries = await t.prisma.moduleSummary.findMany({ where: { testRunId: run.id } });
    expect(summaries.map((summary) => summary.module)).toEqual(['CONTENT']);
  });

  it('answers unchanged texts from the cache on the next audit, at no cost', async () => {
    const before = reviewRequests();
    const run = await audit();
    const facts = await factsOf(run);
    expect(reviewRequests()).toBe(before);
    expect(facts?.fromCache).toBe(facts?.reviewed);
    expect((await aiIssues()).map((issue) => issue.status)).toEqual(['OPEN']);
  });

  it('skips the review when the project turns AI off, and leaves its findings as they are', async () => {
    const run = await audit({ enableAiAnalysis: false });
    expect(aiJob(run)).toMatchObject({ status: 'SKIPPED', result: { reason: 'DISABLED' } });
    expect((await aiIssues()).map((issue) => issue.status)).toEqual(['OPEN']);
  });
});
