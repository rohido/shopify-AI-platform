import type { INestApplicationContext } from '@nestjs/common';
import type {
  IssueDetailDto,
  IssueDto,
  ModuleResultsDto,
  Paginated,
  ProjectDto,
  RunResultsDto,
  TestRunDetailDto,
} from '@qa/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startFixtureSite } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

describe('SEO + Security audit results', () => {
  let t: TestApp;
  let user: TestUser;
  let worker: INestApplicationContext | undefined;
  const closers: (() => Promise<void>)[] = [];
  const org = () => ({ 'x-organization-id': user.orgId });

  async function runAudit(project: ProjectDto): Promise<TestRunDetailDto> {
    const started = await user.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['SEO', 'SECURITY'], configuration: { includeExternalLinks: false } })
      .expect(202);
    return waitFor(
      async () => {
        const response = await user.agent.get(`${API}/test-runs/${started.body.id}`).set(org());
        const run = response.body as TestRunDetailDto;
        return ['COMPLETED', 'FAILED', 'PARTIAL'].includes(run.status) ? run : undefined;
      },
      { timeoutMs: 30_000 },
    );
  }

  async function listIssues(query: string): Promise<Paginated<IssueDto>> {
    const response = await user.agent.get(`${API}/issues?${query}`).set(org()).expect(200);
    return response.body as Paginated<IssueDto>;
  }

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    user = await registerUser(t.http);
    const site = await startFixtureSite('results-store.com');
    closers.push(() => site.store.close());
    worker = await createTestWorker(site.workerOverrides);
  });
  afterEach(async () => {
    await worker?.close();
    worker = undefined;
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it('scores both modules, records evidence-backed issues and stays stable across identical runs', async () => {
    const project = await createProject(user, 'http://results-store.com');
    const first = await runAudit(project);
    expect(first.status).toBe('COMPLETED');
    expect(first.jobs.find((job) => job.jobType === 'seo-audit')?.status).toBe('COMPLETED');
    expect(first.jobs.find((job) => job.jobType === 'security-audit')?.status).toBe('COMPLETED');
    expect(first.overallScore).toEqual(expect.any(Number));

    const results = (
      await user.agent.get(`${API}/test-runs/${first.id}/results`).set(org()).expect(200)
    ).body as RunResultsDto;
    expect(results.overallScore).toBe(first.overallScore);
    const cards = Object.fromEntries(results.modules.map((card) => [card.module, card]));
    expect(cards.SEO?.state).toBe('SCORED');
    expect(cards.SECURITY?.state).toBe('SCORED');
    expect(cards.UI?.state).toBe('NOT_RUN');
    expect(cards.SEO?.summary?.score).toEqual(expect.any(Number));
    expect(results.issues.new).toBe(results.issues.detected);

    const seo = (
      await user.agent.get(`${API}/test-runs/${first.id}/results/SEO`).set(org()).expect(200)
    ).body as ModuleResultsDto;
    expect(seo.facts).toMatchObject([{ kind: 'SEO', robotsFound: true, crawlComplete: true }]);
    const check = (ruleId: string) =>
      seo.executions.find((execution) => execution.ruleId === ruleId);
    expect(check('seo.status.client_error')).toMatchObject({ status: 'EXECUTED', area: 'status' });
    expect(check('seo.status.client_error')?.failed).toBeGreaterThan(0);
    expect(check('seo.redirect.loop')?.findings).toBe(1);
    expect(check('seo.title.missing')).toMatchObject({ failed: 0 });

    const security = (
      await user.agent.get(`${API}/test-runs/${first.id}/results/SECURITY`).set(org()).expect(200)
    ).body as ModuleResultsDto;
    const [securityFacts] = security.facts;
    // An unverified store's audit ran its security checks at the passive level (D-057).
    expect(securityFacts).toMatchObject({
      kind: 'SECURITY',
      platformManaged: true,
      scanLevel: 'PASSIVE',
    });
    expect(securityFacts?.kind === 'SECURITY' && securityFacts.thirdParties[0]?.host).toBe(
      'cdn.shopify.com',
    );

    const issues = await listIssues(`projectId=${project.id}&pageSize=100`);
    const byRule = (ruleId: string) => issues.items.filter((issue) => issue.ruleId === ruleId);
    expect(byRule('seo.status.client_error').map((issue) => issue.entityKey)).toContain(
      'http://results-store.com/missing',
    );
    expect(byRule('seo.redirect.chain').map((issue) => issue.entityKey)).toEqual([
      'http://results-store.com/old-path',
    ]);
    expect(byRule('seo.redirect.loop')).toHaveLength(1);
    // Fixture pages declare /canonical-of-<type> canonicals, which the store answers with 404.
    expect(byRule('seo.canonical.non_200').length).toBeGreaterThan(0);
    expect(byRule('seo.images.missing_alt')[0]?.pageUrl).toBe('http://results-store.com/');
    expect(byRule('sec.transport.https_unavailable')).toHaveLength(1);
    expect(byRule('sec.transport.http_not_redirected')).toHaveLength(1);
    // Shopify-hosted storefront → header gaps are platform context, not merchant defects.
    expect(byRule('sec.headers.csp')[0]).toMatchObject({ severity: 'INFO', findingType: 'INFO' });

    const detail = (
      await user.agent
        .get(`${API}/issues/${byRule('seo.redirect.chain')[0]?.id}`)
        .set(org())
        .expect(200)
    ).body as IssueDetailDto;
    expect(detail.occurrences[0]?.evidence).toContainEqual(
      expect.objectContaining({ kind: 'redirects' }),
    );
    expect(detail.history).toMatchObject([
      { fromStatus: null, toStatus: 'OPEN', reason: 'DETECTED' },
    ]);

    // Identical second run: same issues (no duplicates), nothing new, identical scores.
    const second = await runAudit(project);
    expect(second.overallScore).toBe(first.overallScore);
    const secondResults = (
      await user.agent.get(`${API}/test-runs/${second.id}/results`).set(org()).expect(200)
    ).body as RunResultsDto;
    expect(secondResults.issues.new).toBe(0);
    expect(secondResults.issues.detected).toBe(results.issues.detected);
    const again = await listIssues(`projectId=${project.id}&pageSize=100`);
    expect(again.total).toBe(issues.total);
    expect(new Set(again.items.map((issue) => issue.id))).toEqual(
      new Set(issues.items.map((issue) => issue.id)),
    );
    expect(
      again.items.every(
        (issue) => issue.occurrenceCount === 2 && issue.lastSeenRunId === second.id,
      ),
    ).toBe(true);

    const overview = await user.agent
      .get(`${API}/projects/${project.id}/overview`)
      .set(org())
      .expect(200);
    expect(overview.body.scores).toMatchObject({
      overall: first.overallScore,
      testRunId: second.id,
    });
  });

  it('filters, sorts and paginates issues', async () => {
    const project = await createProject(user, 'http://results-store.com');
    const run = await runAudit(project);
    const all = await listIssues(`projectId=${project.id}&pageSize=100`);
    const severityRank = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
    const ranks = all.items.map((issue) => severityRank.indexOf(issue.severity));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

    const seoHigh = await listIssues(
      `projectId=${project.id}&module=SEO&severity=HIGH&pageSize=100`,
    );
    expect(seoHigh.items.length).toBeGreaterThan(0);
    expect(
      seoHigh.items.every((issue) => issue.module === 'SEO' && issue.severity === 'HIGH'),
    ).toBe(true);

    const byText = await listIssues(`projectId=${project.id}&q=loop-a`);
    expect(byText.items.map((issue) => issue.ruleId)).toContain('seo.redirect.loop');
    const byRule = await listIssues(`testRunId=${run.id}&ruleId=seo.status.client_error`);
    expect(byRule.items.every((issue) => issue.ruleId === 'seo.status.client_error')).toBe(true);
    const page = await listIssues(`projectId=${project.id}&pageSize=2&page=2`);
    expect(page.items).toHaveLength(2);
    expect(page.items[0]?.id).toBe(all.items[2]?.id);
    await user.agent.get(`${API}/issues?status=BOGUS`).set(org()).expect(400);
  });
});
