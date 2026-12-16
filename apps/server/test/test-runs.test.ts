import type { INestApplicationContext } from '@nestjs/common';
import { type ApiErrorBody, OUTBOX_EVENTS, type ProjectDto, type TestRunDetailDto } from '@qa/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OutboxDispatcher } from '../src/modules/outbox/outbox-dispatcher.service.js';
import { startFixtureSite } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

describe('test runs', () => {
  let t: TestApp;
  let user: TestUser;
  let project: ProjectDto;
  let worker: INestApplicationContext | undefined;
  const org = () => ({ 'x-organization-id': user.orgId });

  async function startRun(modules: string[] = ['SEO', 'CONTENT']): Promise<string> {
    const response = await user.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules, configuration: { maxPages: 25 } })
      .expect(202);
    return response.body.id as string;
  }

  async function getRun(id: string): Promise<TestRunDetailDto> {
    const response = await user.agent.get(`${API}/test-runs/${id}`).set(org()).expect(200);
    return response.body as TestRunDetailDto;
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
    project = await createProject(user);
  });
  afterEach(async () => {
    await worker?.close();
    worker = undefined;
  });

  it('creates a pending run and its outbox event atomically', async () => {
    const id = await startRun();
    const run = await getRun(id);
    expect(run.status).toBe('PENDING');
    expect(run.modules).toEqual(['SEO', 'CONTENT']);
    expect(run.configuration.maxPages).toBe(25);
    expect(run.configuration.maxDepth).toBe(5);
    expect(run.triggeredBy?.id).toBe(user.me.user.id);
    const events = await t.prisma.outboxEvent.findMany();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'test-run.requested', status: 'PENDING' });
  });

  it('keeps the project’s settings when an audit overrides only some of them', async () => {
    const own = {
      enableAiAnalysis: false,
      samplesPerPageType: 4,
      rules: { 'ui.visual.changed': { enabled: false } },
    };
    await user.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({ configuration: own })
      .expect(200);
    const run = await getRun(await startRun());
    expect(run.configuration).toMatchObject({ ...own, maxPages: 25 });
  });

  it('allows only one active run per project', async () => {
    await startRun();
    const response = await user.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['SEO'] })
      .expect(409);
    expect((response.body as ApiErrorBody).errorCode).toBe('RUN_ALREADY_ACTIVE');
  });

  it('runs the full pipeline: outbox → discovery → module jobs → finalize', async () => {
    const site = await startFixtureSite('pipeline-store.com');
    project = await createProject(user, site.websiteUrl);
    const id = await startRun(['SEO', 'CONTENT', 'SECURITY']);
    worker = await createTestWorker(site.workerOverrides);
    const finished = await waitFor(async () => {
      const run = await getRun(id);
      return run.status === 'COMPLETED' ? run : undefined;
    });
    await site.store.close();
    // Discovery crawls first; SEO runs its rule pack plus the performance job (skipped without a
    // PageSpeed API key); Security runs; CONTENT fans out into seven sub-module jobs (the last the
    // AI content review) that skip without a connected store.
    expect(finished.jobs).toHaveLength(11);
    const discovery = finished.jobs.find((job) => job.jobType === 'discovery');
    expect(discovery).toMatchObject({ status: 'COMPLETED', module: null });
    expect(discovery?.result?.crawl).toMatchObject({ crawled: expect.any(Number) });
    const statusOf = (module: string) =>
      new Set(finished.jobs.filter((job) => job.module === module).map((job) => job.status));
    expect(statusOf('SEO')).toEqual(new Set(['COMPLETED', 'SKIPPED']));
    expect(finished.jobs.find((job) => job.jobType === 'performance-audit')?.result).toMatchObject({
      reason: 'NO_API_KEY',
    });
    expect(statusOf('SECURITY')).toEqual(new Set(['COMPLETED']));
    expect(statusOf('CONTENT')).toEqual(new Set(['SKIPPED']));
    const contentReasons = new Set(
      finished.jobs
        .filter((job) => job.module === 'CONTENT')
        .map((job) => (job.result as { reason?: string } | null)?.reason),
    );
    expect(contentReasons).toEqual(new Set(['NOT_CONNECTED']));
    expect(finished.startedAt).not.toBeNull();
    expect(finished.completedAt).not.toBeNull();
    const [asked, ended] = await t.prisma.outboxEvent.findMany({ orderBy: { createdAt: 'asc' } });
    expect(asked).toMatchObject({ type: OUTBOX_EVENTS.testRunRequested, status: 'DISPATCHED' });
    // Asked for with the end itself, so that its emails go out whatever happens next.
    expect(ended).toMatchObject({ type: OUTBOX_EVENTS.testRunFinished });

    // EventSource can't send headers, so the stream also accepts ?organizationId=.
    const progress = await user.agent
      .get(`${API}/test-runs/${id}/progress?organizationId=${user.orgId}`)
      .expect(200);
    expect(progress.headers['content-type']).toMatch(/text\/event-stream/);
    expect(progress.text).toContain('event: progress');
    expect(progress.text).toContain('"status":"COMPLETED"');
  });

  it('cancels a run and marks its unfinished jobs', async () => {
    const id = await startRun();
    const response = await user.agent.post(`${API}/test-runs/${id}/cancel`).set(org()).expect(200);
    expect((response.body as TestRunDetailDto).status).toBe('CANCELLED');
    const again = await user.agent.post(`${API}/test-runs/${id}/cancel`).set(org()).expect(409);
    expect((again.body as ApiErrorBody).errorCode).toBe('RUN_NOT_CANCELLABLE');

    // A worker picking up the outbox afterwards must not resurrect the cancelled run.
    worker = await createTestWorker();
    await worker.get(OutboxDispatcher).dispatchBatch();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await getRun(id)).status).toBe('CANCELLED');
  });

  it('retries a cancelled run with the same modules and configuration', async () => {
    const id = await startRun(['UX']);
    await user.agent.post(`${API}/test-runs/${id}/cancel`).set(org()).expect(200);
    const response = await user.agent.post(`${API}/test-runs/${id}/retry`).set(org()).expect(202);
    const retried = await getRun(response.body.id);
    expect(retried.id).not.toBe(id);
    expect(retried.modules).toEqual(['UX']);
    expect(retried.configuration.maxPages).toBe(25);
  });

  it('lists runs across the organization with pagination', async () => {
    const id = await startRun();
    await user.agent.post(`${API}/test-runs/${id}/cancel`).set(org()).expect(200);
    await startRun(['SEO']);
    const page = await user.agent.get(`${API}/test-runs?page=1&pageSize=1`).set(org()).expect(200);
    expect(page.body).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(page.body.items).toHaveLength(1);
    expect(page.body.items[0].projectName).toBe('Store');
  });
});
