import type { INestApplicationContext } from '@nestjs/common';
import {
  completion,
  exampleOf,
  type MockAi,
  type MockAiRequest,
  startMockAi,
} from '@qa/ai/testing';
import { type FixtureShop, startFixtureShop } from '@qa/browser/testing';
import type {
  EvidenceItem,
  ModuleResultsDto,
  TestRunDetailDto,
  UiCaptureDetailDto,
  UiCaptureDto,
} from '@qa/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const SHOP_HOST = 'ai-ux-store.com';
const AI_KEY = 'sk-ai-ux-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';

type Part = { type: string; text?: string };
/** The text and image count of a request with images; null for text-only requests. */
function screenOf(request: MockAiRequest) {
  const content = (request.body.messages as { content: string | Part[] }[])[1]?.content;
  return Array.isArray(content)
    ? {
        text: content.find((part) => part.type === 'text')?.text ?? '',
        images: content.filter((part) => part.type === 'image_url').length,
      }
    : null;
}

/** Remarks on product pages only: one sure, one unsure, one without a suggestion. */
function reply(request: MockAiRequest) {
  const screen = screenOf(request);
  if (!screen) {
    const format = request.body.response_format as { json_schema?: { schema?: unknown } };
    return completion(exampleOf(format.json_schema?.schema));
  }
  const remark = {
    topic: 'CALL_TO_ACTION',
    where: 'Add to cart button',
    problem: 'The button has the same weight as the links around it.',
    suggestion: 'Make it the only filled button on the screen.',
    impact: 'MEDIUM',
    confidence: 0.85,
  };
  return completion({
    remarks: screen.text.includes('product page')
      ? [
          remark,
          { ...remark, topic: 'LAYOUT', confidence: 0.2 },
          { ...remark, topic: 'IMAGERY', suggestion: ' ' },
        ]
      : [],
  });
}

describe('AI UX review in UI audits (P12-03)', () => {
  let t: TestApp;
  let shop: FixtureShop;
  let ai: MockAi;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let projectId: string;
  const org = () => ({ 'x-organization-id': owner.orgId });
  const screens = () => ai.requests().flatMap((request) => screenOf(request) ?? []);

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: SHOP_HOST });
    ai = await startMockAi({ apiKey: AI_KEY, publicHost: AI_HOST });
    ai.queue(...Array.from({ length: 60 }, () => reply));
    t = await createTestApp();
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    worker = await createTestWorker([
      [
        CRAWLER_NETWORK_OPTIONS,
        {
          connectOverrides: {
            [SHOP_HOST]: { host: shop.address, port: shop.port },
            [AI_HOST]: { host: ai.address, port: ai.port },
          },
        },
      ],
      [APP_CONFIG, testConfig({ AI_API_KEY: AI_KEY, AI_BASE_URL: ai.baseUrl })],
    ]);
    projectId = (await createProject(owner, `http://${SHOP_HOST}`)).id;
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await shop?.close();
    await ai?.close();
  });

  async function audit(configuration: Record<string, unknown> = {}): Promise<ModuleResultsDto> {
    const started = await owner.agent
      .post(`${API}/projects/${projectId}/test-runs`)
      .set(org())
      .send({
        modules: ['UI'],
        configuration: {
          samplesPerPageType: 1,
          maxSampledPages: 2,
          includeExternalLinks: false,
          viewports: [{ name: 'mobile', width: 390, height: 844 }],
          ...configuration,
        },
      })
      .expect(202);
    await waitFor(
      async () => {
        const body = (await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()))
          .body as TestRunDetailDto;
        return body.status === 'COMPLETED' ? body : undefined;
      },
      { timeoutMs: 90_000 },
    );
    return (
      await owner.agent.get(`${API}/test-runs/${started.body.id}/results/UI`).set(org()).expect(200)
    ).body as ModuleResultsDto;
  }
  const uxReview = (results: ModuleResultsDto) => {
    const facts = results.facts[0];
    return facts?.kind === 'UI' ? facts.aiUxReview : undefined;
  };
  const aiIssues = () =>
    t.prisma.issue.findMany({
      where: { projectId, ruleId: { startsWith: 'ui.ai.' } },
      select: {
        ruleId: true,
        status: true,
        severity: true,
        findingType: true,
        category: true,
        occurrences: { orderBy: { detectedAt: 'desc' }, take: 1, select: { evidence: true } },
      },
    });

  it('reads nothing unless the project opted in, with AI analysis on', async () => {
    const plain = await audit();
    expect(uxReview(plain)).toBeNull();
    expect(plain.executions.some((check) => check.ruleId.startsWith('ui.ai.'))).toBe(false);
    expect(uxReview(await audit({ enableAiUxReview: true, enableAiAnalysis: false }))).toBeNull();
    expect(screens()).toEqual([]);
  });

  it('reads each template’s first screen and keeps sure, complete remarks as advice', async () => {
    const before = (await audit()).card.summary;
    expect(before?.score).toEqual(expect.any(Number));
    const results = await audit({ enableAiUxReview: true });
    const sent = screens();
    expect(sent.map((screen) => screen.text).sort()).toEqual([
      "The first screen of the store's home page on mobile (390×844).",
      "The first screen of the store's product page on mobile (390×844).",
    ]);
    expect(sent.every((screen) => screen.images === 1)).toBe(true);
    expect(uxReview(results)).toEqual({ screens: 2, withRemarks: 1, unreviewed: [] });
    // Advice is no part of the result: the score, the checks and the counts stay as they were.
    expect(results.card.summary).toEqual(before);
    const issues = await aiIssues();
    expect(issues).toMatchObject([
      {
        ruleId: 'ui.ai.call_to_action',
        status: 'OPEN',
        severity: 'MEDIUM',
        findingType: 'RECOMMENDATION',
        category: 'UX',
      },
    ]);
    const evidence = (issues[0]?.occurrences[0]?.evidence ?? []) as EvidenceItem[];
    expect(evidence.map((item) => item.kind)).toEqual(['screenshot', 'table', 'text']);
    // The screenshots count what the checks found; opened, they list the advice as such.
    const get = async (path: string) =>
      (
        await owner.agent
          .get(`${API}/test-runs/${results.testRunId}/ui-captures${path}`)
          .set(org())
          .expect(200)
      ).body;
    const captures = (await get('')) as UiCaptureDto[];
    const product = captures.find((capture) => capture.pageType === 'PRODUCT');
    const { findings } = (await get(`/${product?.id}`)) as UiCaptureDetailDto;
    expect(findings.filter((finding) => finding.advisory)).toMatchObject([
      { ruleId: 'ui.ai.call_to_action' },
    ]);
    expect(product?.findings).toBe(findings.length - 1);
  });

  it('answers unchanged screens from the cache, and leaves remarks alone when not asked', async () => {
    const asked = screens().length;
    expect(uxReview(await audit({ enableAiUxReview: true }))?.screens).toBe(2);
    expect(screens().length).toBe(asked);
    await audit();
    expect((await aiIssues()).map((issue) => issue.status)).toEqual(['OPEN']);
  });
});
