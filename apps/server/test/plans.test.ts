import type { INestApplicationContext } from '@nestjs/common';
import type { ApiErrorBody, PlanUsageDto, ProjectDto, TestRunDetailDto } from '@qa/core';
import type { Job } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { monthStartOf } from '../src/common/time/month.js';
import { ScheduleHandler } from '../src/modules/automation/schedule.handler.js';
import { PlansService } from '../src/modules/plans/plans.service.js';
import { startFixtureSite } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  type ProviderOverrides,
  resetState,
  type TestApp,
  testConfig,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

/** A public deployment: workspaces start on FREE; PRO_DUO is a plan of its own. */
const config = testConfig({
  DEFAULT_PLAN: 'FREE',
  PLANS: JSON.stringify({
    PRO_DUO: {
      name: 'Pro Duo',
      stores: 2,
      members: 2,
      auditsPerStore: 2,
      pagesPerAudit: 100,
      modules: ['SEO', 'SECURITY', 'CONTENT'],
      securityScanLevel: 'STANDARD',
      figma: true,
      aiBudgetUsd: 2,
    },
  }),
});

describe('plans and usage (P13-01)', () => {
  let t: TestApp;
  let owner: TestUser;
  let worker: INestApplicationContext | undefined;
  const org = (user: TestUser = owner) => ({ 'x-organization-id': user.orgId });
  const usageOf = async (user: TestUser = owner) =>
    (await user.agent.get(`${API}/organizations/${owner.orgId}/plan`).expect(200))
      .body as PlanUsageDto;
  const upgrade = (plan: string | null) => t.app.get(PlansService).assign(owner.orgId, plan);
  const refused = (body: unknown) => {
    const error = body as ApiErrorBody;
    expect(error.errorCode).toBe('PLAN_LIMIT');
    return error.message;
  };
  const addStore = (domain: string) =>
    owner.agent
      .post(`${API}/projects`)
      .set(org())
      .send({ name: domain, websiteUrl: `https://${domain}` });
  const start = (projectId: string, body: object = { modules: ['SEO'] }) =>
    owner.agent.post(`${API}/projects/${projectId}/test-runs`).set(org()).send(body);
  const run = async (id: string) =>
    (await owner.agent.get(`${API}/test-runs/${id}`).set(org()).expect(200))
      .body as TestRunDetailDto;
  const ended = (id: string) =>
    waitFor(
      async () => {
        const detail = await run(id);
        return ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'].includes(detail.status)
          ? detail
          : undefined;
      },
      { timeoutMs: 60_000 },
    );
  const startWorker = async (overrides: ProviderOverrides = []) => {
    worker = await createTestWorker([...overrides, [APP_CONFIG, config]]);
    return worker;
  };
  /** An audit of this store that counted, without running one. */
  const audited = (projectId: string, startedAt = new Date()) =>
    t.prisma.auditUsage.create({
      data: {
        organizationId: owner.orgId,
        projectId,
        counted: true,
        pages: 3,
        browserSeconds: 90,
        startedAt,
      },
    });

  beforeAll(async () => {
    t = await createTestApp([[APP_CONFIG, config]]);
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
  });
  afterEach(async () => {
    await worker?.close();
    worker = undefined;
  });

  it('covers as many stores as the plan says, also against parallel requests', async () => {
    const answers = await Promise.all([addStore('one.example'), addStore('two.example')]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 403]);
    expect(refused(answers.find((answer) => answer.status === 403)?.body)).toContain(
      'Your Free plan covers 1 store.',
    );
    const first = answers.find((answer) => answer.status === 201)?.body as ProjectDto;

    // An archived store makes room, and needs room to come back.
    const setStatus = (status: string) =>
      owner.agent.patch(`${API}/projects/${first.id}`).set(org()).send({ status });
    await setStatus('ARCHIVED').expect(200);
    await addStore('three.example').expect(201);
    refused((await setStatus('ACTIVE').expect(403)).body);
    await upgrade('PRO_DUO');
    await setStatus('ACTIVE').expect(200);
    expect((await usageOf()).stores).toBe(2);
  });

  it('settles modules, pages, AI and scan level when the audit is created', async () => {
    const project = await createProject(owner);
    expect(
      refused((await start(project.id, { modules: ['SEO', 'UI', 'UX'] }).expect(403)).body),
    ).toBe('Your Free plan doesn’t include UI, UX. Leave them out, or move to a bigger plan.');
    refused(
      (
        await start(project.id, {
          modules: ['SECURITY'],
          configuration: { securityScanLevel: 'STANDARD' },
        }).expect(403)
      ).body,
    );
    const id = (
      await start(project.id, { modules: ['SEO'], configuration: { maxPages: 400 } }).expect(202)
    ).body.id as string;
    expect((await run(id)).configuration).toMatchObject({
      maxPages: 50,
      enableAiAnalysis: false,
      securityScanLevel: 'PASSIVE',
    });
  });

  it('meters a finished audit once, and gives the store its next one next month', async () => {
    const site = await startFixtureSite('plans-store.com');
    try {
      const project = await createProject(owner, site.websiteUrl);
      const id = (await start(project.id).expect(202)).body.id as string;
      await startWorker(site.workerOverrides);
      expect((await ended(id)).status).toBe('COMPLETED');
      await owner.agent.post(`${API}/test-runs/${id}/cancel`).set(org()).expect(409);

      const usage = await usageOf();
      expect(usage.plan).toMatchObject({ id: 'FREE', name: 'Free', auditsPerStore: 1 });
      expect(usage).toMatchObject({ stores: 1, members: 1, pendingInvitations: 0, aiTokens: 0 });
      expect(usage.month.audits).toBe(1);
      expect(usage.month.pages).toBeGreaterThan(1);
      expect(usage.month.browserMinutes).toBe(0);
      expect(usage.byStore).toEqual([
        { projectId: project.id, name: 'Store', domain: 'plans-store.com', ...usage.month },
      ]);
      expect(await t.prisma.auditUsage.count()).toBe(1);

      const message = refused((await start(project.id).expect(403)).body);
      expect(message).toMatch(
        /^Your Free plan covers 1 audit per store a month, and this store has had it\. The next one can start on \w+ 1\.$/,
      );
      // Deleting the store and adding it again doesn't start the month over.
      await owner.agent.delete(`${API}/projects/${project.id}`).set(org()).expect(204);
      const again = await createProject(owner, site.websiteUrl);
      expect(refused((await start(again.id).expect(403)).body)).toContain(
        'covers 1 audit a month, and this workspace has had it',
      );

      const lastMonth = new Date(monthStartOf(new Date()).getTime() - 1);
      await t.prisma.auditUsage.updateMany({ data: { startedAt: lastMonth } });
      expect((await usageOf()).month).toEqual({ audits: 0, pages: 0, browserMinutes: 0 });
      await start(again.id).expect(202);
    } finally {
      await site.store.close();
    }
  });

  it('doesn’t count an audit that brought nothing: cancelled at once, or the store is down', async () => {
    const project = await createProject(owner, 'https://nobody-home.example');
    const cancelled = (await start(project.id).expect(202)).body.id as string;
    await owner.agent.post(`${API}/test-runs/${cancelled}/cancel`).set(org()).expect(200);
    const failed = (await start(project.id).expect(202)).body.id as string;
    await startWorker();
    expect((await ended(failed)).status).toBe('FAILED');

    const rows = await t.prisma.auditUsage.findMany({ select: { testRunId: true, counted: true } });
    expect(new Map(rows.map((row) => [row.testRunId, row.counted]))).toEqual(
      new Map([
        [cancelled, false],
        [failed, false],
      ]),
    );
    expect((await usageOf()).month.audits).toBe(0);
    await worker?.close();
    worker = undefined;

    // Cancelled once a module had brought its results: those are there to read, so it counts.
    const late = (await start(project.id).expect(202)).body.id as string;
    await t.prisma.testJob.create({
      data: {
        testRunId: late,
        jobType: 'seo-audit',
        queueName: 'seo-audit',
        module: 'SEO',
        status: 'COMPLETED',
      },
    });
    await owner.agent.post(`${API}/test-runs/${late}/cancel`).set(org()).expect(200);
    expect((await usageOf()).month.audits).toBe(1);
    refused((await start(project.id).expect(403)).body);
  });

  it('shares the month between stores, and after a move to a smaller plan asks to pick', async () => {
    await upgrade('PRO_DUO');
    const one = await createProject(owner, 'https://one.example');
    const two = await createProject(owner, 'https://two.example');
    await audited(one.id);
    await audited(one.id);
    expect(refused((await start(one.id).expect(403)).body)).toContain('2 audits per store a month');
    await start(two.id).expect(202);

    await upgrade(null);
    expect(refused((await start(one.id).expect(403)).body)).toContain(
      'covers 1 store and this workspace has 2. Archive the others',
    );
  });

  it('skips a scheduled audit the plan has no room for, and refuses one it doesn’t cover', async () => {
    const project = await createProject(owner);
    const schedule = `${API}/projects/${project.id}/schedule`;
    const weekly = { frequency: 'WEEKLY', dayOfWeek: 1, hourUtc: 6, enabled: true };
    refused(
      (
        await owner.agent
          .put(schedule)
          .set(org())
          .send({ ...weekly, modules: ['UI'] })
          .expect(403)
      ).body,
    );
    await owner.agent
      .put(schedule)
      .set(org())
      .send({ ...weekly, modules: ['SEO'] })
      .expect(200);
    await audited(project.id);
    const handler = (await startWorker()).get(ScheduleHandler);
    await handler.handle({ data: { projectId: project.id } } as Job);
    const saved = (await owner.agent.get(schedule).set(org()).expect(200)).body.schedule;
    expect(saved.lastError).toContain('Skipped: Your Free plan covers 1 audit per store a month');
    expect(saved.lastRunId).toBeNull();
    expect(await t.prisma.testRun.count()).toBe(0);
  });

  it('counts people with their open invitations', async () => {
    const invitations = `${API}/organizations/${owner.orgId}/invitations`;
    const invite = (email: string) => owner.agent.post(invitations).send({ email, role: 'MEMBER' });
    expect(refused((await invite('ivy@example.com').expect(403)).body)).toContain(
      'The Free plan covers 1 person.',
    );
    await upgrade('PRO_DUO');
    await invite('ivy@example.com').expect(201);
    // Inviting the same person again replaces the invitation; another one is one too many.
    await invite('ivy@example.com').expect(201);
    expect(refused((await invite('max@example.com').expect(403)).body)).toContain('2 people');
    const friend = await registerUser(t.http, 'Friend');
    const members = `${API}/organizations/${owner.orgId}/members`;
    refused(
      (await owner.agent.post(members).send({ email: friend.email, role: 'VIEWER' }).expect(403))
        .body,
    );
    expect(await usageOf()).toMatchObject({ members: 1, pendingInvitations: 1 });
  });

  it('leaves AI and Figma out of plans without them, and caps the AI budget', async () => {
    const ai = `${API}/organizations/${owner.orgId}/ai`;
    expect((await owner.agent.get(`${ai}/usage`).expect(200)).body).toMatchObject({
      enabled: false,
      includedInPlan: false,
      budgetUsd: 0,
      planBudgetUsd: 0,
    });
    const budget = (monthlyBudgetUsd: number | null) =>
      owner.agent.put(`${ai}/budget`).send({ monthlyBudgetUsd });
    expect(refused((await budget(3).expect(403)).body)).toContain('doesn’t include AI');
    refused(
      (
        await owner.agent
          .put(`${API}/organizations/${owner.orgId}/figma`)
          .send({ token: `figd_${'x'.repeat(40)}` })
          .expect(403)
      ).body,
    );
    await upgrade('PRO_DUO');
    expect(refused((await budget(3).expect(403)).body)).toContain('up to $2 of AI a month');
    // The platform's default is more than the plan covers: the plan's amount applies.
    expect((await budget(null).expect(200)).body).toMatchObject({
      includedInPlan: true,
      budgetUsd: 2,
      planBudgetUsd: 2,
    });
    expect((await budget(1.5).expect(200)).body).toMatchObject({ budgetUsd: 1.5 });
  });

  it('shows the plan to every member and to nobody else', async () => {
    await upgrade('INTERNAL');
    const viewer = await registerUser(t.http, 'Viewer');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: viewer.email, role: 'VIEWER' })
      .expect(201);
    expect((await usageOf(viewer)).plan).toMatchObject({ id: 'INTERNAL', stores: null });
    const stranger = await registerUser(t.http, 'Stranger');
    await stranger.agent.get(`${API}/organizations/${owner.orgId}/plan`).expect(403);
  });

  it('assigns plans by id or slug, on the record, and falls back when a plan is gone', async () => {
    const plans = t.app.get(PlansService);
    const { slug } = await t.prisma.organization.findUniqueOrThrow({ where: { id: owner.orgId } });
    expect(await plans.assign(slug, 'PRO_DUO')).toMatchObject({ id: 'PRO_DUO', stores: 2 });
    await expect(plans.assign(slug, 'GOLD')).rejects.toThrow(/Unknown plan GOLD; configured: /);
    await expect(plans.assign('no-such-workspace', 'FREE')).rejects.toThrow(/No workspace/);
    expect(
      await t.prisma.auditLog.findMany({
        where: { action: 'organization.plan_changed' },
        select: { organizationId: true, metadata: true },
      }),
    ).toEqual([{ organizationId: owner.orgId, metadata: { from: null, to: 'PRO_DUO' } }]);

    await t.prisma.organization.update({ where: { id: owner.orgId }, data: { plan: 'RETIRED' } });
    expect((await usageOf()).plan.id).toBe('FREE');
  });
});
