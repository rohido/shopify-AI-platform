import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import { completion, type MockAi, type MockAiRequest, startMockAi } from '@qa/ai/testing';
import type { ProjectDto, TestRunDetailDto } from '@qa/core';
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

const SITE = 'summary-shop.com';
const AI_KEY = 'sk-ai-summary-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';

function startSite() {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title></head><body><main><h1>Shop</h1><p>Plain shop.</p></main></body></html>',
    );
  });
  return new Promise<{ server: Server; port: number }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    ),
  );
}

describe('AI summary of an audit (P12-03)', () => {
  let t: TestApp;
  let ai: MockAi;
  let site: Awaited<ReturnType<typeof startSite>>;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let project: ProjectDto;
  const org = () => ({ 'x-organization-id': owner.orgId });

  /** Names one real check from the input and one it made up. */
  const answer = (request: MockAiRequest) => {
    const input = (request.body.messages as { content: string }[])[1]?.content ?? '';
    const ruleIds = [...input.matchAll(/^- (sec\.[a-z0-9_.]+) \|/gm)].map((match) => match[1]);
    return completion({
      headline: 'The store needs HTTPS before anything else.',
      summary: 'Visitors see a not-secure warning.\n\nFix encryption first, then the headers.',
      priorities: [
        {
          title: 'Turn on HTTPS',
          why: 'Browsers warn visitors',
          ruleIds: [ruleIds[0], 'sec.made.up'],
        },
        { title: 'Invented', why: 'Not in the audit', ruleIds: ['sec.made.up'] },
      ],
      themes: [
        {
          title: 'Server settings',
          explanation: 'One configuration',
          ruleIds: ruleIds.slice(0, 3),
        },
      ],
    });
  };

  beforeAll(async () => {
    site = await startSite();
    ai = await startMockAi({ apiKey: AI_KEY, publicHost: AI_HOST });
    const network = {
      connectOverrides: {
        [SITE]: { host: '127.0.0.1', port: site.port },
        [AI_HOST]: { host: ai.address, port: ai.port },
      },
    };
    t = await createTestApp();
    await resetState(t);
    worker = await createTestWorker([
      [CRAWLER_NETWORK_OPTIONS, network],
      [APP_CONFIG, testConfig({ AI_API_KEY: AI_KEY, AI_BASE_URL: ai.baseUrl })],
    ]);
    owner = await registerUser(t.http, 'Owner');
    project = await createProject(owner, `http://${SITE}`);
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await ai?.close();
    await new Promise((resolve) => site?.server.close(resolve));
  });

  async function audit(configuration: Record<string, unknown> = {}): Promise<TestRunDetailDto> {
    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({
        modules: ['SECURITY'],
        configuration: { includeExternalLinks: false, ...configuration },
      })
      .expect(202);
    const get = async () =>
      (await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()).expect(200))
        .body as TestRunDetailDto;
    await waitFor(
      async () => {
        const run = await get();
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(run.status) ? run : undefined;
      },
      { timeoutMs: 60_000 },
    );
    // The summary is written after the audit finished.
    return waitFor(
      async () => {
        const run = await get();
        return run.aiSummary?.status === 'PENDING' ? undefined : run;
      },
      { timeoutMs: 30_000 },
    );
  }

  it('summarizes a finished audit from check-level counts, keeping only real checks', async () => {
    ai.queue(answer);
    const run = await audit();
    expect(run.aiSummary).toMatchObject({
      status: 'READY',
      headline: 'The store needs HTTPS before anything else.',
      model: 'qwen3.7-flash',
    });
    if (run.aiSummary?.status !== 'READY') {
      throw new Error('no summary');
    }
    expect(run.aiSummary.priorities).toHaveLength(1);
    expect(run.aiSummary.priorities[0]?.ruleIds).toHaveLength(1);
    expect(run.aiSummary.priorities[0]?.ruleIds[0]).toMatch(/^sec\./);
    expect(run.aiSummary.themes[0]?.ruleIds.length).toBeGreaterThan(1);

    const messages = (ai.requests()[0]?.body.messages ?? []) as { content: string }[];
    const input = messages[1]?.content ?? '';
    expect(input).toContain('Modules:\n- SECURITY: score');
    // Counts and checks only: no address of the store leaves for the summary.
    expect(input).not.toContain(SITE);
    expect(
      await t.prisma.aiCall.count({ where: { testRunId: run.id, task: 'EXECUTIVE_SUMMARY' } }),
    ).toBe(1);
  });

  it('writes no summary when the audit turns AI off', async () => {
    const before = ai.requests().length;
    const run = await audit({ enableAiAnalysis: false });
    expect(run.aiSummary).toBeNull();
    expect(ai.requests().length).toBe(before);
  });
});
