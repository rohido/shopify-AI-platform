import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import {
  type AuditScheduleDto,
  type NotificationSettingsDto,
  type ProjectScheduleDto,
  QUEUES,
  type TestRunDetailDto,
} from '@qa/core';
import { defineRule, type Rule, runRules } from '@qa/engine';
import type { Job } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { QueueService } from '../src/common/queue/queue.service.js';
import { ScheduleHandler } from '../src/modules/automation/schedule.handler.js';
import { schedulerId } from '../src/modules/automation/schedule-timer.js';
import { NotificationHandler } from '../src/modules/notifications/notification.handler.js';
import { IssueRecorder } from '../src/modules/rule-engine/issue-recorder.service.js';
import { startFixtureSite } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  TEST_MAIL_DIR,
  type TestApp,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const criticalRule: Rule<{ broken: string[] }> = defineRule<{ broken: string[] }>({
  id: 'security.test.critical_leak',
  module: 'SECURITY',
  category: 'SECURITY',
  severity: 'CRITICAL',
  findingType: 'DEFECT',
  scope: 'PAGE',
  title: 'Secret exposed',
  description: 'A synthetic rule for notification tests.',
  recommendation: 'Rotate the secret.',
  evaluate: (input) => ({
    applicable: input.broken.length,
    findings: input.broken.map((url) => ({
      entityKey: url,
      pageUrl: url,
      evidence: [{ kind: 'url' as const, label: 'Page', url }],
    })),
  }),
});

interface StoredEmail {
  to: string[];
  from: string;
  subject: string;
  html: string;
  text: string;
}

const readEmail = async (messageId: string | null) =>
  JSON.parse(await readFile(path.join(TEST_MAIL_DIR, `${messageId}.json`), 'utf8')) as StoredEmail;

/** A job stand-in that keeps `updateData` calls, like BullMQ does between attempts. */
function fakeJob<T>(data: T): Pick<Job, 'data' | 'updateData'> {
  const job = {
    data,
    updateData: async (next: T) => {
      job.data = next;
    },
  };
  return job as unknown as Pick<Job, 'data' | 'updateData'>;
}

describe('scheduled audits and notifications (P6-05)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let closeSite: () => Promise<void>;
  let websiteUrl: string;
  let owner: TestUser;
  const org = () => ({ 'x-organization-id': owner.orgId });
  const schedules = () => t.app.get(QueueService).get(QUEUES.schedules);

  beforeAll(async () => {
    t = await createTestApp();
    const site = await startFixtureSite('scheduled-store.com');
    websiteUrl = site.websiteUrl;
    closeSite = () => site.store.close();
    worker = await createTestWorker(site.workerOverrides);
  });
  afterAll(async () => {
    await worker.close();
    await closeSite();
    await t.close();
  });
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
  });

  const putSchedule = (projectId: string, body: Record<string, unknown>) =>
    owner.agent.put(`${API}/projects/${projectId}/schedule`).set(org()).send(body);

  it('mirrors a schedule into a BullMQ job scheduler: save, change, pause, remove', async () => {
    const project = await createProject(owner);
    expect(
      (await owner.agent.get(`${API}/projects/${project.id}/schedule`).set(org()).expect(200)).body,
    ).toEqual({ schedule: null });

    const weekly = (
      await putSchedule(project.id, {
        frequency: 'WEEKLY',
        dayOfWeek: 1,
        hourUtc: 6,
        modules: ['SEO', 'SECURITY'],
      }).expect(200)
    ).body as AuditScheduleDto;
    expect(weekly).toMatchObject({
      frequency: 'WEEKLY',
      dayOfWeek: 1,
      dayOfMonth: null,
      hourUtc: 6,
      enabled: true,
      lastRunAt: null,
    });
    const next = new Date(weekly.nextRunAt ?? 0);
    expect([next.getUTCDay(), next.getUTCHours(), next.getUTCMinutes()]).toEqual([1, 6, 0]);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(await schedules().getJobScheduler(schedulerId(project.id))).toMatchObject({
      pattern: '0 6 * * 1',
      tz: 'UTC',
    });

    const monthly = (
      await putSchedule(project.id, {
        frequency: 'MONTHLY',
        dayOfWeek: 3,
        dayOfMonth: 15,
        hourUtc: 23,
        modules: ['SEO'],
      }).expect(200)
    ).body as AuditScheduleDto;
    expect(monthly).toMatchObject({ dayOfWeek: null, dayOfMonth: 15, modules: ['SEO'] });
    expect(new Date(monthly.nextRunAt ?? 0).getUTCDate()).toBe(15);
    expect(await schedules().getJobScheduler(schedulerId(project.id))).toMatchObject({
      pattern: '0 23 15 * *',
    });

    const paused = (
      await putSchedule(project.id, {
        frequency: 'MONTHLY',
        dayOfMonth: 15,
        hourUtc: 23,
        modules: ['SEO'],
        enabled: false,
      }).expect(200)
    ).body as AuditScheduleDto;
    expect(paused).toMatchObject({ enabled: false, nextRunAt: null });
    expect(await schedules().getJobScheduler(schedulerId(project.id))).toBeFalsy();

    await putSchedule(project.id, { frequency: 'WEEKLY', hourUtc: 6, modules: ['SEO'] }).expect(
      400,
    );
    await putSchedule(project.id, {
      frequency: 'WEEKLY',
      dayOfWeek: 1,
      hourUtc: 24,
      modules: ['SEO'],
    }).expect(400);

    await putSchedule(project.id, {
      frequency: 'WEEKLY',
      dayOfWeek: 2,
      hourUtc: 4,
      modules: ['SEO'],
    }).expect(200);
    await owner.agent.delete(`${API}/projects/${project.id}/schedule`).set(org()).expect(204);
    expect(
      (
        (await owner.agent.get(`${API}/projects/${project.id}/schedule`).set(org()))
          .body as ProjectScheduleDto
      ).schedule,
    ).toBeNull();
    expect(await schedules().getJobScheduler(schedulerId(project.id))).toBeFalsy();
  });

  it('sets the timers again where Valkey lost them, as after a restored backup', async () => {
    const [daily, weekly] = [
      await createProject(owner),
      await createProject(owner, 'https://b.example.com'),
    ];
    const body = { hourUtc: 5, modules: ['SEO'] };
    await putSchedule(daily.id, { ...body, frequency: 'DAILY' }).expect(200);
    await putSchedule(weekly.id, { ...body, frequency: 'WEEKLY', dayOfWeek: 1 }).expect(200);
    const timer = (projectId: string) => schedules().getJobScheduler(schedulerId(projectId));
    expect(await timer(daily.id)).toMatchObject({ pattern: '0 5 * * *' });

    // Valkey doesn't know the first any more, has an old time for the second and one of nobody.
    await schedules().removeJobScheduler(schedulerId(daily.id));
    const gone = schedulerId(crypto.randomUUID());
    for (const id of [schedulerId(weekly.id), gone]) {
      await schedules().upsertJobScheduler(id, { pattern: '0 1 1 1 *', tz: 'UTC' });
    }
    await worker.get(ScheduleHandler).onApplicationBootstrap();
    expect(await timer(daily.id)).toMatchObject({ pattern: '0 5 * * *', tz: 'UTC' });
    expect(await timer(weekly.id)).toMatchObject({ pattern: '0 5 * * 1' });
    expect(await schedules().getJobScheduler(gone)).toBeFalsy();
  });

  it('fires a scheduled audit like a member would, once at a time', async () => {
    const project = await createProject(owner, websiteUrl);
    await putSchedule(project.id, {
      frequency: 'WEEKLY',
      dayOfWeek: 1,
      hourUtc: 6,
      modules: ['SEO'],
    }).expect(200);
    const handler = worker.get(ScheduleHandler);
    await handler.handle({ data: { projectId: project.id } } as Job);

    const fired = await t.prisma.auditSchedule.findUniqueOrThrow({
      where: { projectId: project.id },
    });
    expect(fired.lastRunId).toBeTruthy();
    expect(fired.lastError).toBeNull();
    const run = await t.prisma.testRun.findUniqueOrThrow({ where: { id: fired.lastRunId ?? '' } });
    expect(run).toMatchObject({
      projectId: project.id,
      modules: ['SEO'],
      trigger: 'SCHEDULE',
      triggeredById: null,
    });

    // A second slot while that audit is still going is skipped, not queued twice.
    await t.prisma.testRun.update({ where: { id: run.id }, data: { status: 'RUNNING' } });
    await handler.handle({ data: { projectId: project.id } } as Job);
    const skipped = await t.prisma.auditSchedule.findUniqueOrThrow({
      where: { projectId: project.id },
    });
    expect(skipped.lastError).toBe('Skipped: an audit was already running');
    expect(await t.prisma.testRun.count({ where: { projectId: project.id } })).toBe(1);

    const scheduled = (
      await owner.agent.get(`${API}/projects/${project.id}/schedule`).set(org()).expect(200)
    ).body as ProjectScheduleDto;
    expect(scheduled.schedule).toMatchObject({
      lastRunId: run.id,
      lastError: 'Skipped: an audit was already running',
    });
  });

  it('leaves an archived or deleted project alone, and goes on when it comes back', async () => {
    const project = await createProject(owner);
    const fire = () =>
      worker.get(ScheduleHandler).handle({ data: { projectId: project.id } } as Job);
    const audits = () => t.prisma.testRun.count({ where: { projectId: project.id } });
    await putSchedule(project.id, {
      frequency: 'WEEKLY',
      dayOfWeek: 5,
      hourUtc: 12,
      modules: ['SEO'],
    }).expect(200);
    const setStatus = (status: string) =>
      owner.agent.patch(`${API}/projects/${project.id}`).set(org()).send({ status }).expect(200);
    await setStatus('ARCHIVED');
    await fire();
    await owner.agent.delete(`${API}/projects/${project.id}`).set(org()).expect(204);
    await fire();
    expect(await audits()).toBe(0);

    await owner.agent.post(`${API}/deleted-projects/${project.id}/restore`).set(org()).expect(200);
    expect(await schedules().getJobScheduler(schedulerId(project.id))).toMatchObject({
      pattern: '0 12 * * 5',
    });
    await fire();
    expect(await audits()).toBe(1);
  });

  it('emails a summary when an audit finishes', async () => {
    const project = await createProject(owner, websiteUrl);
    const settings = (
      await owner.agent
        .put(`${API}/projects/${project.id}/notifications`)
        .set(org())
        .send({
          onCompletion: true,
          onNewCritical: false,
          emails: ['Owner@Store.com', 'owner@store.com', 'agency@example.com'],
        })
        .expect(200)
    ).body as NotificationSettingsDto;
    expect(settings.emails).toEqual(['owner@store.com', 'agency@example.com']);

    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['SEO'], configuration: { includeExternalLinks: false } })
      .expect(202);
    const run = await waitFor(async () => {
      const response = await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org());
      const detail = response.body as TestRunDetailDto;
      return ['COMPLETED', 'FAILED', 'PARTIAL'].includes(detail.status) ? detail : undefined;
    });
    const message = await waitFor(() =>
      t.prisma.emailMessage.findFirst({
        where: { organizationId: owner.orgId, kind: 'AUDIT_COMPLETED' },
      }),
    );
    expect(message).toMatchObject({
      status: 'SENT',
      to: ['owner@store.com', 'agency@example.com'],
    });
    const email = await readEmail(message.providerMessageId);
    expect(email.subject).toContain('Store');
    expect(email.text).toContain(`http://localhost:3000/audits/${run.id}`);
    expect(email.html).toContain(`http://localhost:3000/audits/${run.id}`);
  });

  it('alerts on new critical issues only, and a retry never repeats a sent email', async () => {
    const project = await createProject(owner);
    await owner.agent
      .put(`${API}/projects/${project.id}/notifications`)
      .set(org())
      .send({ onCompletion: true, onNewCritical: true, emails: ['alerts@store.com'] })
      .expect(200);
    const finished = async (broken: string[]) => {
      const run = await t.prisma.testRun.create({
        data: {
          organizationId: owner.orgId,
          projectId: project.id,
          modules: ['SECURITY'],
          configuration: {},
          status: 'COMPLETED',
          completedAt: new Date(),
        },
      });
      await worker.get(IssueRecorder).record(
        {
          organizationId: owner.orgId,
          projectId: project.id,
          testRunId: run.id,
          module: 'SECURITY',
          ruleIds: [criticalRule.id],
          complete: false,
        },
        runRules([criticalRule], { broken }),
      );
      return run.id;
    };
    const handler = worker.get(NotificationHandler);
    const sentFor = (kind: 'AUDIT_COMPLETED' | 'NEW_CRITICAL_ISSUES') =>
      t.prisma.emailMessage.findMany({ where: { kind }, orderBy: { createdAt: 'asc' } });

    const first = await finished(['/checkout-config.js']);
    const job = fakeJob({ testRunId: first });
    await handler.handle(job);
    const [alert] = await sentFor('NEW_CRITICAL_ISSUES');
    expect(alert).toMatchObject({ status: 'SENT', to: ['alerts@store.com'] });
    const email = await readEmail(alert?.providerMessageId ?? null);
    expect(email.text).toContain('Secret exposed');
    expect(job.data).toEqual({
      testRunId: first,
      sent: ['AUDIT_COMPLETED', 'NEW_CRITICAL_ISSUES'],
    });

    // The same job retried (e.g. after a later failure) sends nothing twice.
    await handler.handle(job);
    expect(await sentFor('AUDIT_COMPLETED')).toHaveLength(1);
    expect(await sentFor('NEW_CRITICAL_ISSUES')).toHaveLength(1);

    // The same critical issue in the next audit is not new: summary only.
    const second = await finished(['/checkout-config.js']);
    await handler.handle(fakeJob({ testRunId: second }));
    expect(await sentFor('AUDIT_COMPLETED')).toHaveLength(2);
    expect(await sentFor('NEW_CRITICAL_ISSUES')).toHaveLength(1);
  });

  it('keeps schedules and notification settings to members of the organization', async () => {
    const project = await createProject(owner);
    const stranger = await registerUser(t.http, 'Stranger');
    const theirs = { 'x-organization-id': stranger.orgId };
    await stranger.agent.get(`${API}/projects/${project.id}/schedule`).set(theirs).expect(404);
    await stranger.agent
      .put(`${API}/projects/${project.id}/notifications`)
      .set(theirs)
      .send({ onCompletion: true, onNewCritical: true, emails: [] })
      .expect(404);

    const viewer = await registerUser(t.http, 'Viewer');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: viewer.email, role: 'VIEWER' })
      .expect(201);
    const asViewer = { 'x-organization-id': owner.orgId };
    await viewer.agent.get(`${API}/projects/${project.id}/notifications`).set(asViewer).expect(200);
    await viewer.agent
      .put(`${API}/projects/${project.id}/schedule`)
      .set(asViewer)
      .send({ frequency: 'WEEKLY', dayOfWeek: 1, hourUtc: 6, modules: ['SEO'] })
      .expect(403);
    await viewer.agent.delete(`${API}/projects/${project.id}/schedule`).set(asViewer).expect(403);
  });
});
