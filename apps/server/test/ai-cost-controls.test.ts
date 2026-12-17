import { apiError, completion, type MockAi, startMockAi } from '@qa/ai/testing';
import type { AiUsageDto, ProjectDto } from '@qa/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiService } from '../src/modules/ai/ai.service.js';
import { AiGatewayService } from '../src/modules/ai/ai-gateway.service.js';
import { budgetsOf } from './helpers/ai.js';
import { createTestApp, resetState, type TestApp, testConfig } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const API_KEY = 'sk-cost-test-0001';
/** Reserved for tests; connect overrides send it to the mock. */
const AI_HOST = 'ai.test';
/** Fixtures are assembled at runtime so repository secret scanners don't flag them. */
const TOKEN = ['shp', 'at_', '0123456789abcdef0123456789abcdef'].join('');

const verdict = z.object({ verdict: z.enum(['ok', 'problem']), reason: z.string() });
const ANSWER = { verdict: 'ok', reason: 'Clear' };

describe('AI cost controls (P12-02)', () => {
  let t: TestApp;
  let mock: MockAi;
  let owner: TestUser;
  let project: ProjectDto;
  const services: AiService[] = [];

  /** A gateway as the worker builds it, with these AI settings. */
  const gateway = (env: Record<string, string> = {}) => {
    const config = testConfig({ AI_API_KEY: API_KEY, AI_BASE_URL: mock.baseUrl, ...env });
    const ai = new AiService(config, {
      connectOverrides: { [AI_HOST]: { host: mock.address, port: mock.port } },
    });
    services.push(ai);
    return new AiGatewayService(config, ai, budgetsOf(config, t), t.prisma);
  };
  const request = (input: string) => ({
    dataClass: 'PUBLIC' as const,
    instructions: 'Judge the product description.',
    input,
    schema: verdict,
    schemaName: 'description_verdict',
  });
  const scope = () => ({ organizationId: owner.orgId, projectId: project.id });
  const calls = () =>
    t.prisma.aiCall.findMany({
      where: { organizationId: owner.orgId },
      orderBy: { createdAt: 'asc' },
      select: { status: true, costMicroUsd: true, error: true, testRunId: true },
    });
  const sentInputs = () =>
    mock.requests().map((sent) => (sent.body.messages as { content: string }[])[1]?.content);

  beforeAll(async () => {
    mock = await startMockAi({ apiKey: API_KEY, publicHost: AI_HOST });
    t = await createTestApp();
  });
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    project = await createProject(owner, 'https://ai-costs.example.com');
  });
  afterAll(async () => {
    await Promise.all(services.map((ai) => ai.onModuleDestroy()));
    await t?.close();
    await mock?.close();
  });

  it('answers unchanged content from the cache, and meters both', async () => {
    const ai = gateway();
    const sentBefore = mock.requests().length;
    mock.queue(completion(ANSWER, { input: 100, output: 20 }));
    const first = await ai.run('CONTENT_QUALITY', scope(), request('Soft organic cotton tee.'));
    const again = await ai.run('CONTENT_QUALITY', scope(), request('Soft organic cotton tee.'));
    expect(first).toEqual({
      status: 'DONE',
      data: ANSWER,
      model: 'qwen3.7-flash',
      cached: false,
      costMicroUsd: 6,
    });
    expect(again).toEqual({
      status: 'DONE',
      data: ANSWER,
      model: 'qwen3.7-flash',
      cached: true,
      costMicroUsd: 0,
    });
    expect(mock.requests().length - sentBefore).toBe(1);
    // 100 input tokens at $0.03/M and 20 output at $0.13/M: 5.6 micro-dollars, rounded up.
    expect(await calls()).toEqual([
      { status: 'SUCCEEDED', costMicroUsd: 6, error: null, testRunId: null },
      { status: 'CACHED', costMicroUsd: 0, error: null, testRunId: null },
    ]);
  });

  it('never serves one provider’s answer to another under the same model name', async () => {
    mock.queue(completion(ANSWER));
    const sentBefore = mock.requests().length;
    await gateway().run('CONTENT_QUALITY', scope(), request('Shared text'));
    const elsewhere = gateway({ AI_BASE_URL: mock.baseUrl.replace('/v1', '/v1/') });
    expect(await elsewhere.run('CONTENT_QUALITY', scope(), request('Shared text'))).toMatchObject({
      cached: true,
    });
    // Another provider gets asked itself (this one refuses the unknown address).
    const other = gateway({ AI_BASE_URL: `${mock.baseUrl}/other` });
    expect(await other.run('CONTENT_QUALITY', scope(), request('Shared text'))).toMatchObject({
      status: 'FAILED',
      kind: 'BAD_REQUEST',
    });
    expect(mock.requests().length - sentBefore).toBe(1);
  });

  it('masks credentials and personal data before anything leaves', async () => {
    const ai = gateway();
    const sentBefore = mock.requests().length;
    mock.queue(completion(ANSWER));
    await ai.run(
      'CONTENT_QUALITY',
      scope(),
      request(`Mail care@shop.example, call +44 20 7946 0958. Key ${TOKEN}.`),
    );
    expect(sentInputs().slice(sentBefore)).toEqual(['Mail [email], call [phone]. Key [secret].']);
  });

  it('keeps admin-only data home until the provider’s terms are confirmed', async () => {
    const sentBefore = mock.requests().length;
    const privateData = { ...request('Draft: winter collection'), dataClass: 'PRIVATE' as const };
    expect(await gateway().run('CONTENT_QUALITY', scope(), privateData)).toMatchObject({
      status: 'SKIPPED',
      reason: 'PRIVATE_DATA',
    });
    expect(mock.requests().length).toBe(sentBefore);
    mock.queue(completion(ANSWER));
    expect(
      await gateway({ AI_PRIVATE_DATA_ALLOWED: 'true' }).run(
        'CONTENT_QUALITY',
        scope(),
        privateData,
      ),
    ).toMatchObject({ status: 'DONE' });
  });

  it('treats what a storefront shows as private while the store sits behind a password', async () => {
    const shown = { ...request('Spring drop, out soon'), dataClass: 'STOREFRONT' as const };
    const ai = gateway();
    const save = (storefrontPassword: string | null) =>
      owner.agent
        .patch(`${API}/projects/${project.id}`)
        .set({ 'x-organization-id': owner.orgId })
        .send({ storefrontPassword })
        .expect(200);
    await save('opensesame');
    const sentBefore = mock.requests().length;
    expect(await ai.run('CONTENT_QUALITY', scope(), shown)).toMatchObject({
      status: 'SKIPPED',
      reason: 'PRIVATE_DATA',
      message: expect.stringContaining('behind a password'),
    });
    expect(await ai.maySend('STOREFRONT', scope())).toBe(false);
    // Without a project nobody can say the store is open; another workspace's project says nothing.
    const stranger = await registerUser(t.http, 'Stranger');
    for (const elsewhere of [
      { organizationId: owner.orgId },
      { organizationId: stranger.orgId, projectId: project.id },
    ]) {
      expect(await ai.maySend('STOREFRONT', elsewhere)).toBe(false);
    }
    expect(mock.requests().length).toBe(sentBefore);
    // What holds nothing of the store's own still goes; so does everything once terms are confirmed.
    expect(await ai.maySend('PUBLIC', scope())).toBe(true);
    const confirmed = gateway({ AI_PRIVATE_DATA_ALLOWED: 'true' });
    expect(await confirmed.maySend('STOREFRONT', scope())).toBe(true);
    // The store opens: its password is removed from the project.
    await save(null);
    mock.queue(completion(ANSWER));
    expect(await ai.run('CONTENT_QUALITY', scope(), shown)).toMatchObject({ status: 'DONE' });
  });

  it('pauses while the provider is down, serves the cache meanwhile, then asks again', async () => {
    const ai = gateway({
      AI_MAX_RETRIES: '0',
      AI_OUTAGE_FAILURES: '2',
      AI_OUTAGE_PAUSE_SECONDS: '1',
    });
    const ask = (text: string) => ai.run('CONTENT_QUALITY', scope(), request(text));
    const down = () => apiError(503, 'ServiceUnavailable', 'Try later');
    mock.queue(completion(ANSWER), down(), completion({ wrong: true }), down(), down());
    const sentBefore = mock.requests().length;
    expect(await ask('known text')).toMatchObject({ status: 'DONE' });
    expect(await ask('one')).toMatchObject({ status: 'FAILED', kind: 'UNAVAILABLE' });
    // An answer, even an unusable one, shows the provider is up: the count starts over.
    expect(await ask('two')).toMatchObject({ status: 'FAILED', kind: 'INVALID_OUTPUT' });
    expect(await ask('three')).toMatchObject({ kind: 'UNAVAILABLE' });
    expect(await ask('four')).toMatchObject({ kind: 'UNAVAILABLE' });
    expect(mock.requests().length - sentBefore).toBe(5);

    const metered = (await calls()).length;
    expect(await ask('five')).toMatchObject({
      status: 'FAILED',
      kind: 'UNAVAILABLE',
      message: expect.stringContaining('paused'),
    });
    expect(await ask('known text')).toMatchObject({ status: 'DONE', cached: true });
    expect(mock.requests().length - sentBefore).toBe(5);
    // Nothing was sent, so nothing is metered but the cached answer.
    expect((await calls()).length).toBe(metered + 1);

    await new Promise((resolve) => setTimeout(resolve, 1_100));
    mock.queue(completion(ANSWER));
    expect(await ask('five')).toMatchObject({ status: 'DONE', cached: false });
  });

  it('holds the workspace’s month, even against parallel requests', async () => {
    // Each request holds about 132 micro-dollars (its input, and 1,000 output tokens at $0.13/M):
    // two fit in 300.
    const ai = gateway({ AI_ORG_MONTHLY_BUDGET_USD: '0.0003', AI_MAX_OUTPUT_TOKENS: '1000' });
    mock.queue({ ...completion(ANSWER), delayMs: 300 }, { ...completion(ANSWER), delayMs: 300 });
    const outcomes = await Promise.all(
      ['one', 'two', 'three', 'four'].map((input) =>
        ai.run('CONTENT_QUALITY', scope(), request(`Product ${input}`)),
      ),
    );
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
      'DONE',
      'DONE',
      'SKIPPED',
      'SKIPPED',
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'SKIPPED')).toEqual([
      expect.objectContaining({ reason: 'BUDGET' }),
      expect.objectContaining({ reason: 'BUDGET' }),
    ]);

    // The workspace's own budget wins over the platform default.
    await t.prisma.organization.update({
      where: { id: owner.orgId },
      data: { aiMonthlyBudgetCents: 0 },
    });
    expect(await gateway().run('CONTENT_QUALITY', scope(), request('Product five'))).toMatchObject({
      status: 'SKIPPED',
      reason: 'BUDGET',
    });
  });

  it('doesn’t stand in the way of an audit that starts at the same moment', async () => {
    // Both lock a row and then write one that names the other's: the wrong lock ends one with an error.
    const budgets = budgetsOf(testConfig(), t);
    for (let round = 0; round < 12; round += 1) {
      const [started] = await Promise.all([
        owner.agent
          .post(`${API}/projects/${project.id}/test-runs`)
          .set('x-organization-id', owner.orgId)
          .send({ modules: ['SEO'] }),
        ...Array.from({ length: 3 }, () =>
          budgets.reserve(scope(), 'CONTENT_QUALITY', 'qwen3.7-flash', 1),
        ),
      ]);
      expect(started.status).toBe(202);
      await t.prisma.testRun.deleteMany({ where: { projectId: project.id } });
    }
  });

  it('caps each audit on its own', async () => {
    const run = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set({ 'x-organization-id': owner.orgId })
      .send({ modules: ['SEO'] })
      .expect(202);
    const ai = gateway({ AI_AUDIT_BUDGET_USD: '0.0001', AI_MAX_OUTPUT_TOKENS: '1000' });
    expect(
      await ai.run('CONTENT_QUALITY', { ...scope(), testRunId: run.body.id }, request('Tee')),
    ).toMatchObject({ status: 'SKIPPED', reason: 'BUDGET' });
    mock.queue(completion(ANSWER));
    expect(await ai.run('CONTENT_QUALITY', scope(), request('Tee'))).toMatchObject({
      status: 'DONE',
    });
  });

  it('meters failures with what they cost, and never resends them', async () => {
    const ai = gateway();
    const sentBefore = mock.requests().length;
    mock.queue(
      completion('Here is my verdict: fine', { input: 200, output: 50 }),
      apiError(401, 'invalid_api_key', 'Incorrect API key provided.'),
    );
    expect(await ai.run('CONTENT_QUALITY', scope(), request('A'))).toMatchObject({
      status: 'FAILED',
      kind: 'INVALID_OUTPUT',
    });
    expect(await ai.run('CONTENT_QUALITY', scope(), request('B'))).toMatchObject({
      status: 'FAILED',
      kind: 'AUTH',
    });
    expect(mock.requests().length - sentBefore).toBe(2);
    // 200 × $0.03/M + 50 × $0.13/M = 12.5 micro-dollars, rounded up; the refused call cost nothing.
    expect(await calls()).toEqual([
      { status: 'FAILED', costMicroUsd: 13, error: 'INVALID_OUTPUT', testRunId: null },
      { status: 'FAILED', costMicroUsd: 0, error: 'AUTH', testRunId: null },
    ]);
  });

  it('skips what would leave the cheapest tier, and everything without a key', async () => {
    const sentBefore = mock.requests().length;
    expect(
      await gateway({ AI_MAX_INPUT_TOKENS: '1000' }).run(
        'CONTENT_QUALITY',
        scope(),
        request('word '.repeat(2000)),
      ),
    ).toMatchObject({ status: 'SKIPPED', reason: 'TOO_LARGE' });
    const off = new AiGatewayService(
      testConfig(),
      new AiService(testConfig(), {}),
      budgetsOf(testConfig(), t),
      t.prisma,
    );
    expect(await off.run('CONTENT_QUALITY', scope(), request('Tee'))).toMatchObject({
      status: 'SKIPPED',
      reason: 'DISABLED',
    });
    expect(mock.requests().length).toBe(sentBefore);
    expect(await calls()).toEqual([]);
  });

  it('shows the month’s usage to members, and lets only admins set the budget', async () => {
    mock.queue(completion(ANSWER, { input: 1000, output: 100 }));
    const ai = gateway();
    await ai.run('CONTENT_QUALITY', scope(), request('Usage'));
    await ai.run('CONTENT_QUALITY', scope(), request('Usage'));
    const org = { 'x-organization-id': owner.orgId };

    const usage = (await owner.agent.get(`${API}/organizations/${owner.orgId}/ai/usage`).set(org))
      .body as AiUsageDto;
    expect(usage).toMatchObject({
      // The API process has no AI key in tests: usage is still shown.
      enabled: false,
      spentUsd: 0.000043,
      budgetUsd: 5,
      customBudgetUsd: null,
      calls: 1,
      cachedCalls: 1,
      failedCalls: 0,
      inputTokens: 1000,
      outputTokens: 100,
      byTask: [
        {
          task: 'CONTENT_QUALITY',
          model: 'qwen3.7-flash',
          calls: 1,
          cachedCalls: 1,
          spentUsd: 0.000043,
        },
      ],
      privateDataAllowed: false,
    });

    const member = await registerUser(t.http, 'Member');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: member.email, role: 'MEMBER' })
      .expect(201);
    await member.agent.get(`${API}/organizations/${owner.orgId}/ai/usage`).set(org).expect(200);
    await member.agent
      .put(`${API}/organizations/${owner.orgId}/ai/budget`)
      .set(org)
      .send({ monthlyBudgetUsd: 50 })
      .expect(403);

    const set = await owner.agent
      .put(`${API}/organizations/${owner.orgId}/ai/budget`)
      .set(org)
      .send({ monthlyBudgetUsd: 12.5 })
      .expect(200);
    expect(set.body).toMatchObject({ budgetUsd: 12.5, customBudgetUsd: 12.5 });
    expect(await t.prisma.auditLog.count({ where: { action: 'ai.budget_changed' } })).toBe(1);
    await owner.agent
      .put(`${API}/organizations/${owner.orgId}/ai/budget`)
      .set(org)
      .send({ monthlyBudgetUsd: 0.001 })
      .expect(400);
    const reset = await owner.agent
      .put(`${API}/organizations/${owner.orgId}/ai/budget`)
      .set(org)
      .send({ monthlyBudgetUsd: null })
      .expect(200);
    expect(reset.body).toMatchObject({ budgetUsd: 5, customBudgetUsd: null });

    // Another workspace's usage stays private.
    const stranger = await registerUser(t.http, 'Stranger');
    await stranger.agent.get(`${API}/organizations/${owner.orgId}/ai/usage`).set(org).expect(403);
  });
});
