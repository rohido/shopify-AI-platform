import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import { completion, type MockAi, startMockAi } from '@qa/ai/testing';
import type { IssueExplanationDto, ProjectDto, TestRunDetailDto } from '@qa/core';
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

const SITE = 'explain-shop.com';
const AI_KEY = 'sk-ai-explain-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';
const EXPLANATION = {
  explanation: 'Other sites can show your shop inside a frame and trick visitors into clicking.',
  steps: ['Ask your developer to send a frame-ancestors header.', 'Run the audit again.'],
};

function startSite() {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title></head><body><main><h1>Shop</h1></main></body></html>',
    );
  });
  return new Promise<{ server: Server; port: number }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    ),
  );
}

describe('"Explain" on issues (P12-03)', () => {
  let t: TestApp;
  let ai: MockAi;
  let site: Awaited<ReturnType<typeof startSite>>;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let project: ProjectDto;
  const org = (user: TestUser = owner) => ({ 'x-organization-id': user.orgId });
  const explain = (issueId: string, user: TestUser = owner) =>
    user.agent.post(`${API}/issues/${issueId}/explain`).set(org(user));
  const issueOf = async (ruleId: string) =>
    (await t.prisma.issue.findFirstOrThrow({ where: { projectId: project.id, ruleId } })).id;

  beforeAll(async () => {
    site = await startSite();
    ai = await startMockAi({ apiKey: AI_KEY, publicHost: AI_HOST });
    const network = {
      connectOverrides: {
        [SITE]: { host: '127.0.0.1', port: site.port },
        [AI_HOST]: { host: ai.address, port: ai.port },
      },
    };
    t = await createTestApp([
      [CRAWLER_NETWORK_OPTIONS, network],
      [APP_CONFIG, testConfig({ AI_API_KEY: AI_KEY, AI_BASE_URL: ai.baseUrl })],
    ]);
    await resetState(t);
    worker = await createTestWorker([[CRAWLER_NETWORK_OPTIONS, network]]);
    owner = await registerUser(t.http, 'Owner');
    project = await createProject(owner, `http://${SITE}`);
    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['SECURITY'], configuration: { includeExternalLinks: false } })
      .expect(202);
    await waitFor(
      async () => {
        const run = (await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()))
          .body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(run.status) ? run : undefined;
      },
      { timeoutMs: 60_000 },
    );
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await ai?.close();
    await new Promise((resolve) => site?.server.close(resolve));
  });

  it('explains an issue in plain words, and the second time for free', async () => {
    const issueId = await issueOf('sec.headers.frame_protection');
    ai.queue(completion(EXPLANATION));
    const first = (await explain(issueId).expect(200)).body as IssueExplanationDto;
    expect(first).toEqual({ ...EXPLANATION, model: 'qwen3.7-flash', cached: false });
    const messages = (ai.requests()[0]?.body.messages ?? []) as { content: string }[];
    expect(messages[1]?.content).toContain(
      'Check: sec.headers.frame_protection (SECURITY) — Pages can be framed by other sites',
    );
    expect(messages[1]?.content).toContain(`Page: http://${SITE}/`);

    const again = (await explain(issueId).expect(200)).body as IssueExplanationDto;
    expect(again.cached).toBe(true);
    expect(ai.requests()).toHaveLength(1);
  });

  it('is for members who may spend the budget, inside their own workspace', async () => {
    const issueId = await issueOf('sec.headers.frame_protection');
    const viewer = await registerUser(t.http, 'Viewer');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: viewer.email, role: 'VIEWER' })
      .expect(201);
    await viewer.agent.post(`${API}/issues/${issueId}/explain`).set(org(owner)).expect(403);
    const stranger = await registerUser(t.http, 'Stranger');
    await explain(issueId, stranger).expect(404);
  });

  it('says why there is no explanation when the budget is used up', async () => {
    await t.prisma.organization.update({
      where: { id: owner.orgId },
      data: { aiMonthlyBudgetCents: 0 },
    });
    const refused = await explain(await issueOf('sec.headers.csp')).expect(409);
    expect(refused.body).toMatchObject({ errorCode: 'AI_UNAVAILABLE' });
    expect(refused.body.message).toContain('budget');
  });
});
