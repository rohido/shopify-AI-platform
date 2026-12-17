import type { INestApplicationContext } from '@nestjs/common';
import {
  apiError,
  completion,
  exampleOf,
  type MockAi,
  type MockAiRequest,
  startMockAi,
} from '@qa/ai/testing';
import type {
  ModuleResultsDto,
  ProjectRuleDto,
  RunResultsDto,
  StoreOverviewDto,
  TestRunDetailDto,
} from '@qa/core';
import type { MockShopify } from '@qa/shopify/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import { ReportModelService } from '../src/modules/reports/report-model.service.js';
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

const SHOP = 'ai-safeguards-test.myshopify.com';
const TOKEN = `shpat_${'5afe9a4d'.repeat(4)}`;
/** Its storefront refuses connections: only the store data is audited. */
const SITE = 'ai-safeguards-store.com';
const AI_KEY = 'sk-ai-safeguards-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';
const PAUSE_SECONDS = 1;

describe('AI next to the audit, never in it (P12-04)', () => {
  let t: TestApp;
  let shopify: MockShopify;
  let ai: MockAi;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let projectId: string;
  let providerDown = true;
  const org = () => ({ 'x-organization-id': owner.orgId });

  /** Down, or finding a grammar mistake in every product text it is shown. */
  const provider = (request: MockAiRequest) => {
    if (providerDown) {
      return apiError(503, 'ServiceUnavailable', 'Try later');
    }
    const format = request.body.response_format as {
      json_schema?: { name?: string; schema?: unknown };
    };
    const input = (request.body.messages as { content: string }[])[1]?.content ?? '';
    const quote = /Text:\n(\p{L}+)/u.exec(input)?.[1];
    if (format.json_schema?.name !== 'content_quality' || !quote) {
      return completion(exampleOf(format.json_schema?.schema));
    }
    const issue = { type: 'GRAMMAR', quote, explanation: 'Wrong word', suggestion: null };
    return completion({ issues: [{ ...issue, confidence: 0.9 }] });
  };

  beforeAll(async () => {
    ({ mock: shopify } = await startShopifyMock(SHOP, { legacyTokens: [TOKEN] }));
    ai = await startMockAi({ apiKey: AI_KEY, publicHost: AI_HOST });
    ai.queue(...Array.from({ length: 200 }, () => provider));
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
      [
        APP_CONFIG,
        testConfig({
          AI_API_KEY: AI_KEY,
          AI_BASE_URL: ai.baseUrl,
          AI_MAX_RETRIES: '0',
          AI_OUTAGE_PAUSE_SECONDS: String(PAUSE_SECONDS),
        }),
      ],
    ]);
    owner = await registerUser(t.http, 'Owner');
    projectId = (await createProject(owner, `https://${SITE}`)).id;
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

  /** Runs a content audit and returns everything that isn't AI advice, and the advice apart. */
  async function audit(configuration: Record<string, unknown> = {}) {
    const started = await owner.agent
      .post(`${API}/projects/${projectId}/test-runs`)
      .set(org())
      .send({ modules: ['CONTENT'], configuration })
      .expect(202);
    const id = started.body.id as string;
    const get = async (path: string) =>
      (await owner.agent.get(`${API}/test-runs/${id}${path}`).set(org()).expect(200)).body;
    const run = await waitFor(
      async () => {
        const detail = (await get('')) as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(detail.status) ? detail : undefined;
      },
      { timeoutMs: 90_000 },
    );
    const results = (await get('/results/CONTENT')) as ModuleResultsDto;
    const overall = (await get('/results')) as RunResultsDto;
    const seen = await t.prisma.issue.findMany({
      where: { projectId, occurrences: { some: { testRunId: id } } },
      orderBy: [{ ruleId: 'asc' }, { entityKey: 'asc' }],
      select: { ruleId: true, entityKey: true, severity: true, findingType: true, status: true },
    });
    const byAi = (ruleId: string) => ruleId.startsWith('content.ai.');
    const facts = results.facts.find((entry) => entry.kind === 'CONTENT_AI');
    return {
      id,
      result: {
        status: run.status,
        overallScore: overall.overallScore,
        summary: results.card.summary,
        checks: results.executions.filter((check) => !byAi(check.ruleId)),
        issues: seen.filter((issue) => !byAi(issue.ruleId)),
      },
      advice: {
        checks: results.executions.filter((check) => byAi(check.ruleId)),
        issues: seen.filter((issue) => byAi(issue.ruleId)),
        facts: facts?.kind === 'CONTENT_AI' ? facts : null,
      },
    };
  }

  it('gives the same result with the provider down, with AI advice, and without AI', async () => {
    const down = await audit();
    expect(down.result.summary?.score).toEqual(expect.any(Number));
    expect(down.result.issues.length).toBeGreaterThan(20);
    expect(down.advice.issues).toEqual([]);
    // A few requests showed the provider was down; the other texts didn't wait for it.
    const asked = ai.requests().length;
    const held = down.advice.facts?.unreviewed.find((entry) => entry.reason === 'FAILED')?.count;
    expect(down.advice.facts?.reviewed).toBe(0);
    expect(held).toBeGreaterThan(asked);

    providerDown = false;
    await new Promise((resolve) => setTimeout(resolve, PAUSE_SECONDS * 1_100));
    const advised = await audit();
    expect(advised.advice.issues.length).toBeGreaterThan(5);
    expect(advised.advice.issues.every((issue) => issue.findingType !== 'DEFECT')).toBe(true);
    const grammar = advised.advice.checks.find(
      (check) => check.ruleId === 'content.ai.product_grammar',
    );
    expect(grammar).toMatchObject({ advisory: true, failed: 0 });
    expect(grammar?.findings).toBeGreaterThan(5);

    // The report names what the checks found first, whatever the advice weighs.
    const reports = t.app.get(ReportModelService);
    const adviceFirstAt = (items: { advisory: boolean }[]) =>
      items.findIndex((item) => item.advisory);
    const report = await reports.build(owner.orgId, advised.id, 'CONTENT');
    const groups = report.detail?.groups ?? [];
    expect(adviceFirstAt(groups)).toBeGreaterThan(0);
    expect(groups.slice(adviceFirstAt(groups)).every((group) => group.advisory)).toBe(true);
    expect(report.recommendations.some((entry) => entry.advisory)).toBe(false);
    expect(report.modules.flatMap((module) => module.topFindings)).not.toContainEqual(
      expect.objectContaining({ advisory: true }),
    );

    const without = await audit({ enableAiAnalysis: false });
    expect(without.advice.checks).toEqual([]);

    expect(advised.result).toEqual(down.result);
    expect(without.result).toEqual(down.result);
    // Three whole audits take longer than a test's usual time on a busy machine.
  }, 90_000);

  it('keeps projects from making advice count', async () => {
    const url = `${API}/projects/${projectId}/rules/content.ai.product_grammar`;
    const set = (override: object) => owner.agent.put(url).set(org()).send(override);
    await set({ weight: 5 }).expect(400);
    await set({ severity: 'CRITICAL' }).expect(400);
    const rule = (await set({ severity: 'HIGH', weight: 0 }).expect(200)).body as ProjectRuleDto;
    expect(rule).toMatchObject({ advisory: true, effectiveSeverity: 'HIGH', effectiveWeight: 0 });
  });
});
