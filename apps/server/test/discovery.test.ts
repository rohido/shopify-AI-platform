import { access } from 'node:fs/promises';
import path from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import type {
  PageDetailDto,
  PageSummaryDto,
  Paginated,
  ProjectDto,
  TestRunDetailDto,
} from '@qa/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { startFixtureSite } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  TEST_ARTIFACTS_DIR,
  type TestApp,
  testConfig,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

describe('discovery', () => {
  let t: TestApp;
  let user: TestUser;
  let worker: INestApplicationContext | undefined;
  const closers: (() => Promise<void>)[] = [];
  const org = () => ({ 'x-organization-id': user.orgId });

  async function runAudit(project: ProjectDto): Promise<TestRunDetailDto> {
    const started = await user.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['SEO'], configuration: { includeExternalLinks: false } })
      .expect(202);
    return waitFor(async () => {
      const response = await user.agent.get(`${API}/test-runs/${started.body.id}`).set(org());
      const run = response.body as TestRunDetailDto;
      return ['COMPLETED', 'FAILED', 'PARTIAL'].includes(run.status) ? run : undefined;
    });
  }

  async function withSite(
    host: string,
    options: Parameters<typeof startFixtureSite>[1] = {},
    settings: Record<string, string> = {},
  ) {
    const site = await startFixtureSite(host, options);
    closers.push(() => site.store.close());
    worker = await createTestWorker([...site.workerOverrides, [APP_CONFIG, testConfig(settings)]]);
    return site;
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
  });
  afterEach(async () => {
    await worker?.close();
    worker = undefined;
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it('crawls, classifies and stores the page inventory with evidence', async () => {
    const site = await withSite('inventory-store.com');
    const project = await createProject(user, site.websiteUrl);
    const run = await runAudit(project);
    expect(run.status).toBe('COMPLETED');
    const discovery = run.jobs.find((job) => job.jobType === 'discovery');
    expect(discovery?.result).toMatchObject({
      stoppedBecause: 'COMPLETED',
      policy: { maxPages: 50, respectRobots: true }, // unverified domain limits
      crawl: { robotsBlocked: 2 },
    });

    const list = await user.agent
      .get(`${API}/projects/${project.id}/pages?pageSize=100`)
      .set(org())
      .expect(200);
    const pages = (list.body as Paginated<PageSummaryDto>).items;
    const byPath = new Map(pages.map((page) => [new URL(page.url).pathname, page]));
    expect(byPath.get('/')).toMatchObject({
      pageType: 'HOME',
      httpStatus: 200,
      depth: 0,
      discoveredVia: 'SEED',
    });
    expect(byPath.get('/products/orphan')).toMatchObject({
      pageType: 'PRODUCT',
      discoveredVia: 'SITEMAP',
    });
    expect(byPath.get('/missing')).toMatchObject({ httpStatus: 404, isIndexable: false });

    const products = await user.agent
      .get(`${API}/projects/${project.id}/pages?type=PRODUCT&pageSize=100`)
      .set(org())
      .expect(200);
    expect(
      (products.body as Paginated<PageSummaryDto>).items.every((p) => p.pageType === 'PRODUCT'),
    ).toBe(true);
    const broken = await user.agent
      .get(`${API}/projects/${project.id}/pages?status=4xx`)
      .set(org())
      .expect(200);
    expect(
      (broken.body as Paginated<PageSummaryDto>).items.map((p) => new URL(p.url).pathname),
    ).toContain('/missing');

    const oldPath = byPath.get('/old-path') as PageSummaryDto;
    const detail = await user.agent
      .get(`${API}/projects/${project.id}/pages/${oldPath.id}`)
      .set(org())
      .expect(200);
    const page = detail.body as PageDetailDto;
    expect(page.snapshot?.metadata.redirects.map((hop) => hop.status)).toEqual([301, 302]);

    const home = byPath.get('/') as PageSummaryDto;
    const homeDetail = (
      await user.agent.get(`${API}/projects/${project.id}/pages/${home.id}`).set(org())
    ).body as PageDetailDto;
    expect(homeDetail.snapshot?.metadata.title).toBe('Home');
    expect(homeDetail.snapshot?.metadata.jsonLd).toEqual([
      { type: 'Organization', valid: true, error: null },
      expect.objectContaining({ valid: false }),
    ]);
    const missingLink = homeDetail.outboundLinks.find((link) =>
      link.destinationUrl.endsWith('/missing'),
    );
    expect(missingLink).toMatchObject({ isInternal: true, httpStatus: 404 });
    expect(
      homeDetail.assets.some((asset) => asset.assetType === 'IMAGE' && asset.altText === null),
    ).toBe(true);

    const snapshot = await t.prisma.pageSnapshot.findFirstOrThrow({ where: { pageId: home.id } });
    await expect(
      access(path.join(TEST_ARTIFACTS_DIR, snapshot.htmlStorageKey as string)),
    ).resolves.toBeUndefined();
  });

  it('goes on with the pages it has when the store stops answering', async () => {
    const site = await withSite(
      'stuck-store.com',
      { silent: ['/collections/all'] },
      { CRAWL_BASE_MINUTES: '0.02', CRAWL_SECONDS_PER_PAGE: '0.001' },
    );
    const project = await createProject(user, site.websiteUrl);
    const run = await runAudit(project);
    expect(run.status).toBe('COMPLETED');
    const discovery = run.jobs.find((job) => job.jobType === 'discovery');
    expect(discovery?.result).toMatchObject({
      stoppedBecause: 'TIME_LIMIT',
      policy: { timeLimitMs: expect.any(Number) },
      message: expect.stringMatching(/too slowly .* covers \d+ of the \d+ pages found/),
    });
  });

  it('fails when the store answers with an error, instead of finding nothing wrong', async () => {
    const site = await withSite('closed-store.com', { answers: { '/': 402 } });
    const project = await createProject(user, site.websiteUrl);
    const run = await runAudit(project);
    expect(run.status).toBe('FAILED');
    expect(run.errorMessage).toContain('closed-store.com answers with an error (HTTP 402)');
    expect(site.store.requests).toHaveLength(1);
  });

  it('fails fast on a password-protected store and succeeds once the password is set', async () => {
    const site = await withSite('locked-store.com', { password: 'letmein' });
    const project = await createProject(user, site.websiteUrl);

    const blocked = await runAudit(project);
    expect(blocked.status).toBe('FAILED');
    expect(blocked.errorMessage).toMatch(/password protected/i);
    expect(
      blocked.jobs.filter((job) => job.module !== null).every((job) => job.status === 'SKIPPED'),
    ).toBe(true);

    await user.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({ storefrontPassword: 'wrong' })
      .expect(200);
    const rejected = await runAudit(project);
    expect(rejected.errorMessage).toMatch(/rejected/i);

    const updated = await user.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({ storefrontPassword: 'letmein' })
      .expect(200);
    expect((updated.body as ProjectDto).hasStorefrontPassword).toBe(true);
    expect(JSON.stringify(updated.body)).not.toContain('letmein');
    const stored = await t.prisma.project.findUniqueOrThrow({ where: { id: project.id } });
    expect(stored.storefrontPasswordEncrypted).not.toContain('letmein');

    const unlocked = await runAudit(project);
    expect(unlocked.status).toBe('COMPLETED');
  });

  it("keeps another organization's pages private", async () => {
    const site = await withSite('private-store.com');
    const project = await createProject(user, site.websiteUrl);
    await runAudit(project);
    const page = await t.prisma.page.findFirstOrThrow({ where: { projectId: project.id } });
    const intruder = await registerUser(t.http, 'Intruder');
    const asIntruder = { 'x-organization-id': intruder.orgId };
    await intruder.agent.get(`${API}/projects/${project.id}/pages`).set(asIntruder).expect(404);
    await intruder.agent
      .get(`${API}/projects/${project.id}/pages/${page.id}`)
      .set(asIntruder)
      .expect(404);
  });
});
