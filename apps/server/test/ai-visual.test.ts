import type { INestApplicationContext } from '@nestjs/common';
import {
  completion,
  exampleOf,
  type MockAi,
  type MockAiRequest,
  startMockAi,
} from '@qa/ai/testing';
import { type FixtureShop, startFixtureShop } from '@qa/browser/testing';
import type { EvidenceItem, TestRunDetailDto, UiCaptureDto } from '@qa/core';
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

const SHOP_HOST = 'ai-visual-store.com';
const AI_KEY = 'sk-ai-visual-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';

type Message = { role: string; content: string | { type: string; image_url?: { url: string } }[] };
const messagesOf = (request: MockAiRequest) => (request.body.messages ?? []) as Message[];
/** Images go only with visual readings; the other requests carry their schema. */
const imagesOf = (request: MockAiRequest) => {
  const content = messagesOf(request)[1]?.content;
  return Array.isArray(content) ? content.filter((part) => part.type === 'image_url') : [];
};
const isReading = (request: MockAiRequest) => imagesOf(request).length > 0;

/** Reads region 1 as an intended banner and invents a region it wasn't shown. */
function reply(request: MockAiRequest) {
  if (!isReading(request)) {
    const format = request.body.response_format as { json_schema?: { schema?: unknown } };
    return completion(exampleOf(format.json_schema?.schema));
  }
  return completion({
    summary: 'A red sale banner was added at the top; the rest of the page moved down.',
    regions: [
      {
        region: 1,
        change: 'A red banner with a sale message now sits above the header.',
        verdict: 'LIKELY_INTENDED',
        reason: 'It renders cleanly and the content below keeps its layout.',
      },
      { region: 9, change: 'Invented.', verdict: 'LIKELY_DEFECT', reason: 'Not shown.' },
    ],
  });
}

describe('AI reading of visual changes (P12-03)', () => {
  let t: TestApp;
  let shop: FixtureShop;
  let ai: MockAi;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let projectId: string;
  const org = () => ({ 'x-organization-id': owner.orgId });
  const readings = () => ai.requests().filter(isReading);

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: SHOP_HOST });
    ai = await startMockAi({ apiKey: AI_KEY, publicHost: AI_HOST });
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

  async function audit(configuration: Record<string, unknown> = {}): Promise<string> {
    const started = await owner.agent
      .post(`${API}/projects/${projectId}/test-runs`)
      .set(org())
      .send({
        modules: ['UI'],
        configuration: {
          samplesPerPageType: 1,
          maxSampledPages: 2,
          includeExternalLinks: false,
          viewports: [{ name: 'desktop', width: 1280, height: 800 }],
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
    return started.body.id as string;
  }
  const captures = async (runId: string) =>
    (await owner.agent.get(`${API}/test-runs/${runId}/ui-captures`).set(org()).expect(200))
      .body as UiCaptureDto[];
  const visualEvidence = async () => {
    const issues = await t.prisma.issue.findMany({
      where: { projectId, ruleId: 'ui.visual.changed' },
      select: {
        occurrences: { orderBy: { detectedAt: 'desc' }, take: 1, select: { evidence: true } },
      },
    });
    return issues.map((issue) => (issue.occurrences[0]?.evidence ?? []) as EvidenceItem[]);
  };

  it('reads the changed regions of pages that look different and keeps the finding as is', async () => {
    ai.queue(...Array.from({ length: 40 }, () => reply));
    await audit();
    expect(readings()).toEqual([]);

    shop.setTheme('sale');
    const changed = await captures(await audit());
    const requests = readings();
    expect(requests.length).toBe(changed.length);
    for (const request of requests) {
      // Before and after of each region shown, as JPEG; the schema goes in the instructions.
      const images = imagesOf(request);
      expect(images.length % 2).toBe(0);
      expect(
        images.every((image) => image.image_url?.url.startsWith('data:image/jpeg;base64,')),
      ).toBe(true);
      expect(String(messagesOf(request)[0]?.content)).toContain('LIKELY_DEFECT');
    }
    for (const capture of changed) {
      expect(capture.visual?.regions.length).toBeGreaterThan(0);
      // The banner sits at the top of the page: the largest change starts there.
      expect(capture.visual?.regions[0]?.y).toBeLessThan(200);
      const largest = capture.visual?.regions[0];
      expect(capture.visual?.review).toMatchObject({
        summary: 'A red sale banner was added at the top; the rest of the page moved down.',
        regions: [{ verdict: 'LIKELY_INTENDED', x: largest?.x, y: largest?.y }],
        model: 'qwen3.7-flash',
      });
      // Only region 1 was read: the invented region is dropped.
      expect(capture.visual?.review?.regions).toHaveLength(1);
    }
    const evidence = await visualEvidence();
    expect(evidence).toHaveLength(changed.length);
    for (const items of evidence) {
      expect(items.map((item) => item.kind)).toEqual(['visual_diff', 'list']);
      expect(items[1]).toMatchObject({
        kind: 'list',
        label: 'AI reading (advisory · qwen3.7-flash)',
        items: [
          'A red sale banner was added at the top; the rest of the page moved down.',
          'Region 1 — looks intended: A red banner with a sale message now sits above the header. It renders cleanly and the content below keeps its layout.',
        ],
      });
    }
  });

  it('reads nothing when the audit turns AI off, and the finding goes without a reading', async () => {
    const before = readings().length;
    const run = await captures(await audit({ enableAiAnalysis: false }));
    expect(readings().length).toBe(before);
    expect(run.every((capture) => capture.visual?.review === null)).toBe(true);
    expect(run.every((capture) => (capture.visual?.regions.length ?? 0) > 0)).toBe(true);
    for (const items of await visualEvidence()) {
      expect(items.map((item) => item.kind)).toEqual(['visual_diff']);
    }
  });
});
