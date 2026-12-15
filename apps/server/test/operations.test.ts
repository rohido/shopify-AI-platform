import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import type { FailedJobDto, MeResponse, Paginated, QueueStatusDto } from '@qa/core';
import { ALL_QUEUES, QUEUES } from '@qa/core';
import { type Job, UnrecoverableError } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_CONFIG, type AppConfig } from '../src/common/config/app-config.js';
import { QueueService } from '../src/common/queue/queue.service.js';
import { RedisService } from '../src/common/redis/redis.module.js';
import {
  FAILURE_DIGEST_JOB,
  JobFailuresService,
} from '../src/modules/operations/job-failures.service.js';
import { OperatorMailService } from '../src/modules/operations/operator-mail.service.js';
import { PlatformStatusService } from '../src/modules/operations/platform-status.service.js';
import { PlatformWatchService } from '../src/modules/operations/platform-watch.service.js';
import { ProjectsService } from '../src/modules/projects/projects.service.js';
import { ReportHandler } from '../src/modules/reports/report.handler.js';
import { MaintenanceHandler } from '../src/modules/retention/maintenance.handler.js';
import { type MockSentry, startMockSentry } from './helpers/mock-sentry.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

describe('operating the platform (P13-05)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let sentry: MockSentry;
  let operator: TestUser;
  const reports = () => t.app.get(QueueService).get(QUEUES.reportGeneration);

  beforeAll(async () => {
    sentry = await startMockSentry();
    const config = testConfig({ SENTRY_DSN: sentry.dsn });
    t = await createTestApp([[APP_CONFIG, config]]);
    worker = await createTestWorker([[APP_CONFIG, config]]);
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
    await sentry.close();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await resetState(t);
    sentry.events.length = 0;
    operator = await registerUser(t.http, 'Opal Operator');
    await t.prisma.user.update({
      where: { id: operator.me.user.id },
      data: { isOperator: true },
    });
  });

  /** A report job that fails for good, with the reason given. */
  const failReport = async (error: Error, data: Record<string, unknown> = {}): Promise<Job> => {
    vi.spyOn(worker.get(ReportHandler), 'handle').mockRejectedValueOnce(error);
    const job = await reports().add('report', data, { attempts: 1 });
    await waitFor(async () => job.isFailed());
    return job;
  };
  const failed = async (queue: string = QUEUES.reportGeneration) =>
    (await operator.agent.get(`${API}/operations/queues/${queue}/failed`).expect(200))
      .body as Paginated<FailedJobDto>;

  it('is for operators only; for everyone else it isn’t there', async () => {
    const admin = await registerUser(t.http, 'Ada Admin');
    const me = async (user: TestUser) =>
      ((await user.agent.get(`${API}/auth/me`).expect(200)).body as MeResponse).operator;
    expect([await me(operator), await me(admin)]).toEqual([true, false]);
    const job = await failReport(new Error('Chromium crashed'));
    const path = `${API}/operations/queues`;
    await admin.agent.get(path).expect(404);
    await admin.agent.get(`${path}/report-generation/failed`).expect(404);
    await admin.agent.post(`${path}/report-generation/failed/${job.id}/retry`).expect(404);
    await admin.agent.delete(`${path}/report-generation/failed/${job.id}`).expect(404);
    expect(await job.isFailed()).toBe(true);
    await operator.agent.get(`${path}/nonsense/failed`).expect(400);
  });

  it('shows every queue with its load and workers', async () => {
    const queues = (await operator.agent.get(`${API}/operations/queues`).expect(200))
      .body as QueueStatusDto[];
    expect(queues.map(({ name }) => name)).toEqual([...ALL_QUEUES]);
    for (const queue of queues) {
      expect(queue, queue.name).toMatchObject({ waiting: 0, failed: 0, workers: 1 });
    }
  });

  describe('keeping watch', () => {
    const HOUR = 60 * 60_000;
    let backups: string;
    let config: AppConfig;

    beforeAll(async () => {
      backups = await mkdtemp(join(tmpdir(), 'qa-backups-'));
      config = testConfig({ BACKUP_DIR: backups, ALERT_DISK_FREE_PERCENT: '0' });
    });
    afterAll(() => rm(backups, { recursive: true }));

    /** The worker's look at the platform, with other settings than the running one's. */
    const look = (settings: AppConfig, now = Date.now()) => {
      const watch = new PlatformWatchService(
        settings,
        worker.get(QueueService),
        worker.get(RedisService),
        worker.get(PlatformStatusService, { strict: false }),
        worker.get(OperatorMailService, { strict: false }),
      );
      return watch.look(now);
    };
    const health = async () => {
      const { status, body } = await request(t.http).get(`${API}/health/platform`);
      return [status, (body as { problems: string[] }).problems] as const;
    };
    const emails = () => t.prisma.emailMessage.count({ where: { kind: 'PLATFORM_PROBLEM' } });
    const backup = async (name: string, at: number) => {
      const file = join(backups, name);
      await writeFile(file, 'dump');
      await utimes(file, new Date(at), new Date(at));
    };

    it('tells an uptime monitor whether all is well', async () => {
      expect(await health()).toEqual([503, [expect.stringMatching(/^No worker is running/)]]);
      await backup('qa-old.dump', Date.now() - 50 * HOUR);
      await backup('qa-new.dump', Date.now() - 3 * HOUR);
      await look(config);
      expect(await health()).toEqual([200, []]);
      expect(await emails()).toBe(0);

      vi.spyOn(t.prisma, '$queryRaw').mockRejectedValueOnce(new Error('gone'));
      expect(await health()).toEqual([503, ['The database can’t be reached.']]);
    });

    it('starts with an empty installation, and says what it couldn’t look at', async () => {
      const artifacts = { driver: 'file' as const, dir: join(backups, 'not-yet/files') };
      await look({ ...config, artifacts, backupDir: join(backups, 'nowhere') });
      expect(await health()).toEqual([
        503,
        [expect.stringMatching(/^The backups couldn’t be checked: ENOENT/)],
      ]);
    });

    it('notices a late backup, a full disk and jobs that wait, and tells operators once a day', async () => {
      await backup('qa-new.dump', Date.now() - 30 * HOUR);
      await reports().pause();
      await reports().add('report', {});
      try {
        const full = { ...config, alerts: { ...config.alerts, diskFreePercent: 101 } };
        const problems = [
          expect.stringMatching(/^Jobs have waited for more than 60 minutes/),
          expect.stringMatching(/^The disk is almost full: \d+ % is left/),
          'There is no database backup from the last day.',
        ];
        await look(full, Date.now() + 2 * HOUR);
        expect(await health()).toEqual([503, problems]);
        expect(await emails()).toBe(3);
        await look(full, Date.now() + 2 * HOUR);
        expect(await emails()).toBe(3);

        const path = `${API}/operations/problems`;
        expect((await operator.agent.get(path).expect(200)).body).toEqual(problems);
        const other = await registerUser(t.http);
        await other.agent.get(path).expect(404);
      } finally {
        await reports().obliterate({ force: true });
        await reports().resume();
      }
    });
  });

  it('lists failed jobs with their store, without secrets, and gives them another try', async () => {
    const project = await createProject(operator);
    const job = await failReport(
      new Error(`Refused: Authorization: Bearer ${'A1b2C3d4'.repeat(5)}`),
      { projectId: project.id, reportId: 'r', note: 'private' },
    );
    const { items, total } = await failed();
    expect(total).toBe(1);
    expect(items[0]).toMatchObject({
      id: job.id,
      queue: 'report-generation',
      name: 'report',
      attempts: 1,
      store: `Store · ${operator.me.organizations[0]?.name}`,
      testRunId: null,
    });
    expect(items[0]?.reason).not.toContain('A1b2C3d4');
    expect(JSON.stringify(items)).not.toContain('private');

    vi.restoreAllMocks();
    const again = vi.spyOn(worker.get(ReportHandler), 'handle').mockResolvedValueOnce(undefined);
    const retry = () =>
      operator.agent.post(`${API}/operations/queues/report-generation/failed/${job.id}/retry`);
    await retry().expect(204);
    await waitFor(async () => job.isCompleted());
    expect(again).toHaveBeenCalledOnce();
    expect((await failed()).total).toBe(0);
    await retry().expect(409);

    const other = await failReport(new Error('Out of memory'));
    const path = `${API}/operations/queues/report-generation/failed/${other.id}`;
    await operator.agent.delete(path).expect(204);
    await operator.agent.delete(path).expect(404);
    const log = await t.prisma.auditLog.findMany({
      where: { action: { startsWith: 'operations.' } },
      orderBy: { createdAt: 'asc' },
    });
    expect(log.map(({ action, resourceId }) => [action, resourceId])).toEqual([
      ['operations.job_retried', job.id],
      ['operations.job_discarded', other.id],
    ]);
  });

  it('reports jobs that failed for good and tells the operators once per interval', async () => {
    await failReport(new Error('Chromium crashed for jane@example.com'));
    await failReport(new Error('Disk full'));
    // The store's fault, not ours: nobody is woken for a wrong storefront password.
    await failReport(new UnrecoverableError('The storefront password is wrong'));
    expect(
      (await sentry.next(2)).map(({ tags, exception }) => [tags.queue, exception.values[0]?.value]),
    ).toEqual([
      ['report-generation', 'Chromium crashed for [email]'],
      ['report-generation', 'Disk full'],
    ]);

    const delayed = await waitFor(async () => {
      const jobs = await t.app.get(QueueService).get(QUEUES.maintenance).getDelayed();
      const digests = jobs.filter((job) => job.name === FAILURE_DIGEST_JOB);
      return digests.length > 0 ? digests : undefined;
    });
    expect(delayed).toHaveLength(1);
    await worker.get(MaintenanceHandler).handle(delayed[0] as Job);
    const mails = await t.prisma.emailMessage.findMany({ where: { kind: 'JOBS_FAILED' } });
    expect(mails.map(({ to, subject }) => [to, subject])).toEqual([
      [[operator.email], '2 jobs failed'],
    ]);
  });

  it('keeps quiet while a job still has attempts left', async () => {
    const noted = worker.get(JobFailuresService);
    const job = { name: 'report', id: '1', attemptsMade: 1, opts: { attempts: 3 } } as Job;
    await noted.noted(QUEUES.reportGeneration, job, new Error('for now'));
    const maintenance = t.app.get(QueueService).get(QUEUES.maintenance);
    const planned = (await maintenance.getDelayed()).filter(
      ({ name }) => name === FAILURE_DIGEST_JOB,
    );
    expect(planned).toEqual([]);
    expect(sentry.events).toEqual([]);
  });

  it('reports what breaks in the API by route, not what it answers on purpose', async () => {
    const asOwner = { 'x-organization-id': operator.orgId };
    const project = await createProject(operator);
    vi.spyOn(t.app.get(ProjectsService), 'get').mockRejectedValueOnce(new Error('Broken query'));
    await operator.agent.get(`${API}/projects/${project.id}`).set(asOwner).expect(500);
    await operator.agent.get(`${API}/projects/${crypto.randomUUID()}`).set(asOwner).expect(404);
    const [event, ...rest] = await sentry.next();
    expect(rest).toEqual([]);
    expect(event).toMatchObject({
      tags: { service: 'qa-api', route: `GET ${API}/projects/:projectId` },
      exception: { values: [{ value: 'Broken query' }] },
    });
    expect(JSON.stringify(event)).not.toContain(project.id);
  });

  it('passes on what breaks in the web app, without who or which record', async () => {
    const id = crypto.randomUUID();
    const report = (user: TestUser, message: string) =>
      user.agent.post(`${API}/client-errors`).send({
        name: 'TypeError',
        message,
        stack: `TypeError: ${message}\n    at render (https://app.example.com/a.js:1:2)`,
        path: `/projects/${id}/pages`,
      });
    await report(operator, 'x is undefined').expect(204);
    const [event] = await sentry.next();
    expect(event).toMatchObject({
      platform: 'javascript',
      tags: { service: 'qa-web', page: '/projects/:id/pages' },
      exception: { values: [{ type: 'TypeError', value: 'x is undefined' }] },
    });
    expect(JSON.stringify(event)).not.toContain(id);
    expect(JSON.stringify(event)).not.toContain(operator.email);

    await operator.agent.post(`${API}/auth/logout`).expect(204);
    await report(operator, 'signed out').expect(401);
    const other = await registerUser(t.http, 'Loopy Page');
    for (let n = 0; n < 30; n += 1) {
      await report(other, `again ${n}`).expect(204);
    }
    await report(other, 'too often').expect(429);
  });
});
