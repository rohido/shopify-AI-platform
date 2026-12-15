import type { INestApplicationContext } from '@nestjs/common';
import type {
  AuditLogEntryDto,
  AuditScheduleDto,
  CreatedShareLinkDto,
  DeletedProjectDto,
  MeResponse,
  Paginated,
  ProjectDto,
  StoreOverviewDto,
  TestRunDetailDto,
} from '@qa/core';
import { QUEUES } from '@qa/core';
import type { Job } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { QueueService } from '../src/common/queue/queue.service.js';
import {
  type AuditRef,
  captureKey,
  designKey,
  journeyVideoKey,
  pageCopyKey,
  reportKey,
} from '../src/common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../src/common/storage/artifact-storage.js';
import { DAY_MS } from '../src/common/time/day.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { ScheduleHandler } from '../src/modules/automation/schedule.handler.js';
import { schedulerId } from '../src/modules/automation/schedule-timer.js';
import { EvidenceRetentionService } from '../src/modules/retention/evidence-retention.service.js';
import {
  MAINTENANCE_JOB,
  MaintenanceHandler,
} from '../src/modules/retention/maintenance.handler.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const config = testConfig({ SUPPORT_EMAIL: 'help@example.com' });
const { graceMs, evidenceMs, pageCopiesMs } = config.retention;
const ago = (ms: number) => new Date(Date.now() - ms);

describe('retention and erasure (P13-10)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let storage: ArtifactStorage;
  let owner: TestUser;
  const org = () => ({ 'x-organization-id': owner.orgId });
  const maintain = () => worker.get(MaintenanceHandler).handle({ name: MAINTENANCE_JOB } as Job);
  const stored = async (key: string) => (await storage.get(key)) !== null;

  beforeAll(async () => {
    t = await createTestApp([[APP_CONFIG, config]]);
    worker = await createTestWorker([[APP_CONFIG, config]]);
    storage = t.app.get<ArtifactStorage>(ARTIFACT_STORAGE);
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Olive Owner');
  });

  const join = async (name: string, role: string): Promise<TestUser> => {
    const user = await registerUser(t.http, name);
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: user.email, role })
      .expect(201);
    return user;
  };

  const finishedRun = async (
    project: ProjectDto,
    at: Date,
    data: Partial<Prisma.TestRunUncheckedCreateInput> = {},
  ): Promise<AuditRef> => {
    const run = await t.prisma.testRun.create({
      data: {
        organizationId: owner.orgId,
        projectId: project.id,
        status: 'COMPLETED',
        modules: ['SEO'],
        configuration: {},
        createdAt: at,
        startedAt: at,
        completedAt: at,
        ...data,
      },
      select: { id: true },
    });
    return { projectId: project.id, testRunId: run.id };
  };

  /** One screenshot with its files; `name` tells the pages of a test apart. */
  const capture = async (audit: AuditRef, name: string): Promise<string> => {
    const { id } = await t.prisma.uiCapture.create({
      data: {
        ...audit,
        pageUrl: `https://shop.example.com/${name}`,
        pageType: 'PAGE',
        viewport: 'desktop',
        width: 1440,
        height: 900,
        durationMs: 1,
      },
      select: { id: true },
    });
    const keys = {
      screenshotKey: captureKey(audit, id, 'full'),
      thumbnailKey: captureKey(audit, id, 'thumb'),
    };
    await t.prisma.uiCapture.update({ where: { id }, data: keys });
    for (const key of Object.values(keys)) {
      await storage.put(key, Buffer.from(name), 'image/webp');
    }
    return id;
  };

  const snapshot = async (audit: AuditRef, path: string): Promise<string> => {
    const url = `https://shop.example.com${path}`;
    const page = await t.prisma.page.upsert({
      where: { projectId_url: { projectId: audit.projectId, url } },
      create: {
        projectId: audit.projectId,
        url,
        pageType: 'PAGE',
        depth: 0,
        discoveredVia: 'LINK',
      },
      update: {},
      select: { id: true },
    });
    const htmlStorageKey = pageCopyKey(audit, page.id);
    await storage.put(htmlStorageKey, Buffer.from('html'), 'application/gzip');
    await t.prisma.pageSnapshot.create({
      data: {
        pageId: page.id,
        testRunId: audit.testRunId,
        htmlStorageKey,
        metadata: { status: 200, title: path },
      },
    });
    return htmlStorageKey;
  };

  const issue = async (
    audit: AuditRef,
    data: Partial<Prisma.IssueUncheckedCreateInput>,
    evidence: Prisma.InputJsonValue = [],
  ): Promise<string> => {
    const row = await t.prisma.issue.create({
      data: {
        organizationId: owner.orgId,
        projectId: audit.projectId,
        fingerprint: crypto.randomUUID(),
        ruleId: 'seo.title.missing',
        module: 'SEO',
        category: 'SEO',
        severity: 'HIGH',
        findingType: 'DEFECT',
        title: 'Finding',
        description: '',
        recommendation: '',
        entityType: 'PAGE',
        entityKey: 'https://shop.example.com/',
        firstSeenRunId: audit.testRunId,
        lastSeenRunId: audit.testRunId,
        ...data,
      },
      select: { id: true },
    });
    await t.prisma.issueOccurrence.create({
      data: { issueId: row.id, testRunId: audit.testRunId, severity: 'HIGH', evidence },
    });
    return row.id;
  };

  describe('projects', () => {
    const deleted = async (user = owner) =>
      (await user.agent.get(`${API}/deleted-projects`).set(org()).expect(200))
        .body as DeletedProjectDto[];
    const remove = (projectId: string) =>
      owner.agent.delete(`${API}/projects/${projectId}`).set(org());
    const restore = (projectId: string, user = owner, orgId = owner.orgId) =>
      user.agent
        .post(`${API}/deleted-projects/${projectId}/restore`)
        .set('x-organization-id', orgId);

    it('come back as they were until they are erased, for admins only', async () => {
      const project = await createProject(owner);
      const saved = await owner.agent
        .put(`${API}/projects/${project.id}/schedule`)
        .set(org())
        .send({ frequency: 'WEEKLY', dayOfWeek: 1, hourUtc: 6, modules: ['SEO'] })
        .expect(200);
      const run = await owner.agent
        .post(`${API}/projects/${project.id}/test-runs`)
        .set(org())
        .send({ modules: ['SEO'] })
        .expect(202);
      await remove(project.id).expect(204);

      // Its audit stops, and its schedule waits with it instead of being thrown away.
      const stopped = await t.prisma.testRun.findUniqueOrThrow({ where: { id: run.body.id } });
      expect(stopped.status).toBe('CANCELLED');
      await worker.get(ScheduleHandler).handle({ data: { projectId: project.id } } as Job);
      expect(await t.prisma.testRun.count()).toBe(1);

      const [entry] = await deleted();
      expect(entry).toMatchObject({ id: project.id, name: 'Store' });
      const kept = Date.parse(entry?.erasedAfter ?? '') - Date.parse(entry?.deletedAt ?? '');
      expect(kept).toBe(graceMs);

      const member = await join('Mia Member', 'MEMBER');
      await member.agent.get(`${API}/deleted-projects`).set(org()).expect(403);
      await restore(project.id, member).expect(403);
      const outsider = await registerUser(t.http, 'Outsider');
      await restore(project.id, outsider, outsider.orgId).expect(404);

      const back = (await restore(project.id).expect(200)).body as ProjectDto;
      expect(back).toEqual({ ...project, updatedAt: back.updatedAt, lastRun: back.lastRun });
      expect(await deleted()).toEqual([]);
      await restore(project.id).expect(404);
      const { schedule } = (
        await owner.agent.get(`${API}/projects/${project.id}/schedule`).set(org()).expect(200)
      ).body as { schedule: AuditScheduleDto };
      expect(schedule.nextRunAt).toBe((saved.body as AuditScheduleDto).nextRunAt);
    });

    it('don’t come back next to a newer project for the same store, or once their time is over', async () => {
      const first = await createProject(owner);
      await remove(first.id).expect(204);
      const second = await createProject(owner);
      await restore(first.id).expect(409);
      await remove(second.id).expect(204);
      await t.prisma.project.update({
        where: { id: first.id },
        data: { deletedAt: ago(graceMs + 1000) },
      });
      await restore(first.id).expect(404);
      expect((await deleted()).map(({ id }) => id)).toEqual([second.id]);
    });

    it('are erased with everything they had after the grace period, and nothing else is', async () => {
      const project = await createProject(owner);
      const neighbour = await createProject(owner, 'https://neighbour.example.com');
      const audits = await Promise.all(
        [project, neighbour].map((each) => finishedRun(each, ago(DAY_MS), { modules: ['UI'] })),
      );
      const [audit, other] = audits as [AuditRef, AuditRef];
      const keys = (ref: AuditRef) => [
        pageCopyKey(ref, 'p'),
        captureKey(ref, 'c', 'full'),
        journeyVideoKey(ref, 'u'),
        reportKey(ref, 'r'),
        designKey(ref.projectId, 'f', 'frame', 'thumb'),
      ];
      for (const key of [...keys(audit), ...keys(other)]) {
        await storage.put(key, Buffer.from('x'), 'text/plain');
      }
      for (const ref of [audit, other]) {
        await snapshot(ref, '/');
        await capture(ref, 'home');
        await issue(ref, {});
        // No foreign key ties synced records to their project.
        const at = new Date();
        await t.prisma.product.create({
          data: {
            projectId: ref.projectId,
            externalId: 'gid://shopify/Product/1',
            title: 'Mug',
            handle: 'mug',
            descriptionHtml: '',
            status: 'ACTIVE',
            tracksInventory: true,
            hasOnlyDefaultVariant: true,
            publications: [],
            metafields: [],
            sourceCreatedAt: at,
            sourceUpdatedAt: at,
            lastSyncRunId: ref.testRunId,
            lastSyncedAt: at,
          },
        });
      }
      await t.prisma.auditUsage.create({
        data: {
          organizationId: owner.orgId,
          ...audit,
          counted: true,
          pages: 3,
          browserSeconds: 4,
          startedAt: new Date(),
        },
      });
      await owner.agent
        .put(`${API}/projects/${project.id}/schedule`)
        .set(org())
        .send({ frequency: 'WEEKLY', dayOfWeek: 1, hourUtc: 6, modules: ['SEO'] })
        .expect(200);
      await remove(project.id).expect(204);

      await maintain();
      expect(await t.prisma.project.count()).toBe(2); // still within the grace period

      await t.prisma.project.update({
        where: { id: project.id },
        data: { deletedAt: ago(graceMs + 1000) },
      });
      await maintain();
      expect(await rowsOf('project_id', project.id)).toEqual({});
      expect(await t.prisma.project.findUnique({ where: { id: project.id } })).toBeNull();
      expect(await Promise.all(keys(audit).map(stored))).toEqual(Array(5).fill(false));
      const schedules = t.app.get(QueueService).get(QUEUES.schedules);
      expect(await schedules.getJobScheduler(schedulerId(project.id))).toBeFalsy();
      // What the audit used stays counted, and the log names what is gone.
      expect(
        await t.prisma.auditUsage.findMany({ select: { pages: true, projectId: true } }),
      ).toEqual([{ pages: 3, projectId: null }]);
      const log = await owner.agent
        .get(`${API}/organizations/${owner.orgId}/audit-log?actor=system`)
        .expect(200);
      expect((log.body as Paginated<AuditLogEntryDto>).items).toMatchObject([
        { title: 'Erased a deleted project for good', detail: 'Store' },
      ]);

      expect(await Promise.all(keys(other).map(stored))).toEqual(Array(5).fill(true));
      expect(await rowsOf('project_id', neighbour.id)).toMatchObject({
        issues: 1,
        pages: 1,
        products: 1,
        test_runs: 1,
        ui_captures: 1,
      });
    });
  });

  /** Rows still pointing at `id`, by table, whatever tables there are: none may be forgotten. */
  async function rowsOf(
    column: 'organization_id' | 'project_id',
    id: string,
  ): Promise<Record<string, number>> {
    const tables = await t.prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = ${column}`;
    const counts: Record<string, number> = {};
    for (const { table_name: table } of tables) {
      const [row] = await t.prisma.$queryRawUnsafe<{ count: bigint }[]>(
        `SELECT count(*) FROM "${table}" WHERE "${column}" = $1::uuid`,
        id,
      );
      if (row && row.count > 0n) {
        counts[table] = Number(row.count);
      }
    }
    return counts;
  }

  describe('workspaces', () => {
    const remove = (user: TestUser, name: string) =>
      user.agent.delete(`${API}/organizations/${owner.orgId}`).send({ name });

    it('close at once when an owner deletes them, and everyone who runs them is told', async () => {
      const name = owner.me.organizations[0]?.name ?? '';
      const admin = await join('Ada Admin', 'ADMIN');
      const viewer = await join('Vera Viewer', 'VIEWER');
      const project = await createProject(owner);
      const running = await owner.agent
        .post(`${API}/projects/${project.id}/test-runs`)
        .set(org())
        .send({ modules: ['SEO'] })
        .expect(202);
      const audit = await finishedRun(project, ago(DAY_MS));
      const link = (
        await owner.agent
          .post(`${API}/test-runs/${audit.testRunId}/share-links`)
          .set(org())
          .send({ scope: 'EXECUTIVE', expiresInDays: 7 })
          .expect(201)
      ).body as CreatedShareLinkDto;
      const shared = new URL(link.url).pathname;
      await owner.agent.get(shared).expect(200);

      await remove(admin, name).expect(403);
      const wrong = await remove(owner, 'Something else').expect(400);
      expect(wrong.body.details[0]).toMatchObject({ path: 'name' });
      await remove(owner, name).expect(204);

      const me = (await owner.agent.get(`${API}/auth/me`).expect(200)).body as MeResponse;
      expect(me.organizations).toEqual([]);
      expect(me.retention).toEqual({ graceDays: 14, evidenceDays: 180 });
      for (const user of [owner, admin, viewer]) {
        await user.agent.get(`${API}/projects`).set(org()).expect(403);
      }
      await owner.agent.get(shared).expect(404);
      const stopped = await t.prisma.testRun.findUniqueOrThrow({ where: { id: running.body.id } });
      expect(stopped.status).toBe('CANCELLED');

      const mails = await t.prisma.emailMessage.findMany({ where: { kind: 'WORKSPACE_DELETED' } });
      expect(mails.map(({ to }) => to).sort()).toEqual([[owner.email], [admin.email]].sort());
      expect(mails[0]?.subject).toBe(`${name} was deleted`);

      // Still there within the grace period; then not a row or file of it is left.
      await maintain();
      expect(await t.prisma.organization.count({ where: { id: owner.orgId } })).toBe(1);
      const file = reportKey(audit, 'r');
      await storage.put(file, Buffer.from('x'), 'application/pdf');
      await t.prisma.organization.update({
        where: { id: owner.orgId },
        data: { deletedAt: ago(graceMs + 1000) },
      });
      await maintain();
      expect(await t.prisma.organization.count({ where: { id: owner.orgId } })).toBe(0);
      expect(await rowsOf('organization_id', owner.orgId)).toEqual({});
      expect(await stored(file)).toBe(false);
      // The people keep their accounts and their own workspaces.
      expect(await t.prisma.user.count()).toBe(3);
      expect(await t.prisma.organization.count()).toBe(2);
    });
  });

  describe('stores that lose their app', () => {
    it('lose what came through it after the grace period; what the storefront shows stays', async () => {
      const project = await createProject(owner);
      const audit = await finishedRun(project, ago(DAY_MS), { modules: ['SEO', 'CONTENT', 'UX'] });
      const record = [
        {
          kind: 'record',
          label: 'Product',
          source: 'Shopify Admin API',
          externalId: '1',
          fields: [],
        },
      ];
      const about = {
        page: await issue(audit, {}),
        product: await issue(audit, {
          entityType: 'PRODUCT',
          entityKey: 'gid://shopify/Product/1',
        }),
        content: await issue(audit, {
          module: 'CONTENT',
          category: 'INVENTORY',
          entityType: 'SITE',
        }),
        quoting: await issue(audit, { ruleId: 'seo.schema.price' }, record),
      };
      await t.prisma.testJob.createMany({
        data: (['SEO', 'CONTENT'] as const).map((module) => ({
          testRunId: audit.testRunId,
          jobType: `${module}-job`,
          queueName: 'q',
          module,
          status: 'COMPLETED' as const,
          result: { facts: { kind: module } },
        })),
      });
      const report = reportKey(audit, 'r');
      await storage.put(report, Buffer.from('x'), 'application/pdf');
      await t.prisma.report.create({
        data: { organizationId: owner.orgId, ...audit, scope: 'CONTENT', storageKey: report },
      });
      await t.prisma.aiResult.createMany({
        data: (['CONTENT_QUALITY', 'EXECUTIVE_SUMMARY'] as const).map((task) => ({
          organizationId: owner.orgId,
          cacheKey: task,
          task,
          data: {},
          expiresAt: new Date(Date.now() + DAY_MS),
        })),
      });
      await t.prisma.projectIntegration.create({
        data: {
          organizationId: owner.orgId,
          projectId: project.id,
          mode: 'OAUTH',
          status: 'DISCONNECTED',
          shopDomain: 'gone.myshopify.com',
        },
      });
      const due = new Date(Date.now() + graceMs);
      await t.prisma.project.update({
        where: { id: project.id },
        data: { storeErasureDueAt: due },
      });

      const overview = async () =>
        (await owner.agent.get(`${API}/projects/${project.id}/store`).set(org()).expect(200))
          .body as StoreOverviewDto;
      await maintain();
      expect(await overview()).toMatchObject({
        erasureDueAt: due.toISOString(),
        connection: { status: 'DISCONNECTED' },
      });
      expect(await t.prisma.issue.count()).toBe(4);

      await t.prisma.project.update({
        where: { id: project.id },
        data: { storeErasureDueAt: ago(1000) },
      });
      await maintain();
      expect(await overview()).toMatchObject({ erasureDueAt: null, connection: null });
      expect((await t.prisma.issue.findMany()).map(({ id }) => id)).toEqual([about.page]);
      const jobs = await t.prisma.testJob.findMany({ orderBy: { module: 'asc' } });
      expect(jobs.map(({ module, result }) => [module, result])).toEqual([
        ['SEO', { facts: { kind: 'SEO' } }],
        ['CONTENT', null],
      ]);
      expect(await stored(report)).toBe(false);
      expect(await t.prisma.report.count()).toBe(0);
      expect((await t.prisma.aiResult.findMany()).map(({ task }) => task)).toEqual([
        'EXECUTIVE_SUMMARY',
      ]);
      expect(await t.prisma.testRun.count()).toBe(1);
    });
  });

  describe('evidence of old audits', () => {
    it('goes after its time, except what the latest audits and visual baselines need', async () => {
      const project = await createProject(owner);
      const old = ago(evidenceMs + 3 * DAY_MS);
      const oldest = await finishedRun(project, old, { modules: ['UI', 'UX', 'SEO'] });
      const failed = await finishedRun(project, ago(evidenceMs + 2 * DAY_MS), {
        modules: ['UX'],
        status: 'FAILED',
      });
      // Old as well, but no later audit covered the module.
      const lastUx = await finishedRun(project, ago(evidenceMs + DAY_MS), { modules: ['UX'] });
      const recent = await finishedRun(project, ago(DAY_MS), { modules: ['UI', 'SEO'] });

      const baseline = await capture(oldest, 'baseline');
      const replaced = await capture(oldest, 'replaced');
      const fresh = await capture(recent, 'fresh');
      await t.prisma.visualBaseline.create({
        data: {
          projectId: project.id,
          pageKey: '/baseline',
          viewport: 'desktop',
          captureId: baseline,
        },
      });
      const copies = [await snapshot(oldest, '/'), await snapshot(recent, '/')];
      const videos: string[] = [];
      for (const audit of [oldest, failed, lastUx]) {
        const videoKey = journeyVideoKey(audit, 'journey');
        videos.push(videoKey);
        await storage.put(videoKey, Buffer.from('x'), 'video/webm');
        await t.prisma.uxTestResult.create({
          data: {
            ...audit,
            testId: 'cart.add',
            name: 'Add to cart',
            viewport: 'desktop',
            status: 'FAILED',
            preconditions: '',
            action: '',
            expected: '',
            actual: '',
            durationMs: 1,
            videoKey,
          },
        });
      }
      const kept = await issue(oldest, {});
      const summary = { totalChecks: 9, passedChecks: 8, failedChecks: 1, findingsBySeverity: {} };
      for (const { testRunId } of [oldest, recent]) {
        await t.prisma.moduleSummary.create({
          data: { testRunId, module: 'SEO', score: 80, ...summary },
        });
      }

      await maintain();

      const detail = async ({ testRunId }: AuditRef) =>
        (await owner.agent.get(`${API}/test-runs/${testRunId}`).set(org()).expect(200))
          .body as TestRunDetailDto;
      expect((await detail(oldest)).evidenceRemovedAt).not.toBeNull();
      expect((await detail(failed)).evidenceRemovedAt).not.toBeNull();
      expect((await detail(lastUx)).evidenceRemovedAt).toBeNull();
      expect((await detail(recent)).evidenceRemovedAt).toBeNull();

      const full = (audit: AuditRef, id: string) => stored(captureKey(audit, id, 'full'));
      expect(await full(oldest, baseline)).toBe(true);
      expect(await full(oldest, replaced)).toBe(false);
      expect(await full(recent, fresh)).toBe(true);
      expect(await Promise.all(videos.map(stored))).toEqual([false, false, true]);
      expect(await Promise.all(copies.map(stored))).toEqual([false, true]);
      const keys = await t.prisma.uiCapture.findMany({ select: { id: true, screenshotKey: true } });
      expect(new Map(keys.map(({ id, screenshotKey }) => [id, screenshotKey !== null]))).toEqual(
        new Map([
          [baseline, true],
          [replaced, false],
          [fresh, true],
        ]),
      );
      expect(await t.prisma.pageSnapshot.count({ where: { testRunId: oldest.testRunId } })).toBe(0);

      // Scores and issues stay, so the two audits can still be compared.
      expect(await t.prisma.issue.count({ where: { id: kept } })).toBe(1);
      const comparison = await owner.agent
        .get(`${API}/test-runs/${recent.testRunId}/results/comparison?against=${oldest.testRunId}`)
        .set(org())
        .expect(200);
      expect(comparison.body).toMatchObject({
        seo: null,
        scores: [{ module: 'SEO', current: 80, previous: 80 }],
      });
    });

    it('loses only the page copies first', async () => {
      const project = await createProject(owner);
      const audit = await finishedRun(project, ago(pageCopiesMs + DAY_MS));
      const running = await finishedRun(project, ago(pageCopiesMs + DAY_MS), {
        status: 'RUNNING',
        completedAt: null,
      });
      const [copy, inUse] = [await snapshot(audit, '/'), await snapshot(running, '/')];
      await maintain();
      expect([await stored(copy), await stored(inUse)]).toEqual([false, true]);
      const left = await t.prisma.pageSnapshot.findMany({
        where: { testRunId: audit.testRunId },
        select: { htmlStorageKey: true, metadata: true },
      });
      expect(left).toEqual([{ htmlStorageKey: null, metadata: { status: 200, title: '/' } }]);
    });
  });

  it('ends audits nothing works on any more, so the store can be audited again', async () => {
    const [stuck, fresh] = [
      await createProject(owner),
      await createProject(owner, 'https://other.example.com'),
    ];
    const run = (project: ProjectDto, createdAt: Date) =>
      t.prisma.testRun.create({
        data: {
          organizationId: owner.orgId,
          projectId: project.id,
          status: 'RUNNING',
          modules: ['SEO'],
          configuration: {},
          createdAt,
          startedAt: createdAt,
          jobs: { create: { jobType: 'seo-audit', queueName: QUEUES.seoAudit, status: 'RUNNING' } },
        },
      });
    const [lost, running] = [await run(stuck, ago(2 * DAY_MS)), await run(fresh, ago(60_000))];
    const start = () =>
      owner.agent
        .post(`${API}/projects/${stuck.id}/test-runs`)
        .set('x-organization-id', owner.orgId)
        .send({ modules: ['SEO'] });
    await start().expect(409);

    await maintain();
    const stateOf = (id: string) =>
      t.prisma.testRun.findUniqueOrThrow({
        where: { id },
        select: { status: true, jobs: { select: { status: true } } },
      });
    expect(await stateOf(lost.id)).toEqual({
      status: 'CANCELLED',
      jobs: [{ status: 'CANCELLED' }],
    });
    expect(await stateOf(running.id)).toMatchObject({ status: 'RUNNING' });
    await start().expect(202);
  });

  it('runs every part each night, also when one fails, and then reports the failure', async () => {
    const queue = t.app.get(QueueService).get(QUEUES.maintenance);
    await worker.get(MaintenanceHandler).onApplicationBootstrap();
    expect(await queue.getJobScheduler('maintenance')).toMatchObject({
      pattern: config.retention.cron,
      tz: 'UTC',
    });

    const project = await createProject(owner);
    await t.prisma.project.update({
      where: { id: project.id },
      data: { deletedAt: ago(graceMs + 1000) },
    });
    const past = ago(1000);
    await t.prisma.session.updateMany({ data: { expiresAt: past } });
    await t.prisma.aiResult.create({
      data: {
        organizationId: owner.orgId,
        cacheKey: 'k',
        task: 'VISUAL_DIFF',
        data: {},
        expiresAt: past,
      },
    });
    const broken = vi
      .spyOn(worker.get(EvidenceRetentionService), 'expirePageCopies')
      .mockRejectedValueOnce(new Error('storage down'));
    await expect(maintain()).rejects.toThrow('Maintenance failed for: pageCopies');
    broken.mockRestore();
    expect(await t.prisma.project.count()).toBe(0);
    expect(await t.prisma.session.count()).toBe(0);
    expect(await t.prisma.aiResult.count()).toBe(0);
  });
});
