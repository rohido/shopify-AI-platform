import type { INestApplicationContext } from '@nestjs/common';
import type { PerformanceFacts, TestRunDetailDto } from '@qa/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { startFixtureSite } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const SITE = 'locked-speed-store.com';
const PASSWORD = 'opensesame';
/** Lighthouse emulates a phone; the crawler's own user agent never says this. */
const LIGHTHOUSE_UA_MARK = 'Mobile Safari';

describe('local Lighthouse fallback (P7-06)', () => {
  let t: TestApp;
  let owner: TestUser;
  let worker: INestApplicationContext;
  let site: Awaited<ReturnType<typeof startFixtureSite>>;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    site = await startFixtureSite(SITE, { password: PASSWORD });
    t = await createTestApp();
    // No PageSpeed key, local runs on: the store is password-protected anyway.
    worker = await createTestWorker([
      ...site.workerOverrides,
      [APP_CONFIG, { ...testConfig(), pagespeedApiKey: null, localLighthouse: true }],
    ]);
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
    await site.store.close();
  });

  it('measures a password-protected store with Lighthouse on the worker, past the password', async () => {
    const project = await createProject(owner, site.websiteUrl);
    await owner.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({ storefrontPassword: PASSWORD })
      .expect(200);
    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['SEO'], configuration: { includeExternalLinks: false } })
      .expect(202);
    const run = await waitFor(
      async () => {
        const detail = (
          await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()).expect(200)
        ).body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(detail.status) ? detail : undefined;
      },
      { timeoutMs: 150_000, intervalMs: 500 },
    );
    expect(run.jobs.find((job) => job.jobType === 'performance-audit')?.status).toBe('COMPLETED');

    const job = await t.prisma.testJob.findFirstOrThrow({
      where: { testRunId: run.id, jobType: 'performance-audit' },
      select: { result: true },
    });
    const facts = (job.result as { facts: PerformanceFacts }).facts;
    expect(facts).toMatchObject({ source: 'LOCAL', fieldDataQueried: false, origin: null });
    expect(
      facts.pages.map((page) => [
        new URL(page.url).pathname,
        page.error,
        page.field,
        page.lab?.lighthouseVersion?.split('.')[0],
      ]),
    ).toEqual([
      ['/', null, null, '13'],
      ['/products/alpha', null, null, '13'],
      ['/collections/all', null, null, '13'],
      ['/blogs/news/hello', null, null, '13'],
    ]);
    expect(facts.pages.every((page) => (page.lab?.lcpMs ?? 0) > 0)).toBe(true);

    // Lighthouse's Chromium carried the unlock cookie: it loaded the pages, never the password page.
    const fromLighthouse = site.store.requests.filter((request) =>
      request.userAgent?.includes(LIGHTHOUSE_UA_MARK),
    );
    expect(fromLighthouse.map((request) => request.path)).toEqual(
      expect.arrayContaining(['/', '/products/alpha', '/collections/all', '/blogs/news/hello']),
    );
    expect(fromLighthouse.some((request) => request.path === '/password')).toBe(false);
    // The worker's browser sent the password form itself, like a shopper (D-046).
    expect(site.store.requests).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        path: '/password',
        origin: new URL(site.websiteUrl).origin,
      }),
    );
  }, 180_000);
});
