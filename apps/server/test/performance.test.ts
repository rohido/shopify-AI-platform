import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { PerformanceFacts, TestRunDetailDto } from '@qa/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { PERFORMANCE_ENDPOINTS } from '../src/modules/performance/google-performance.client.js';
import { startFixtureSite } from './helpers/fixture-network.js';
import { cruxResponse, pagespeedResponse } from './helpers/google-performance.js';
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

const SITE = 'speed-store.com';
const ORIGIN = `http://${SITE}`;
const KEY = 'test-pagespeed-key-123';
/** Test servers bind to IPv4 loopback only. */
const LOOPBACK = '127.0.0.1';

interface Received {
  pagespeed: URLSearchParams[];
  crux: Record<string, unknown>[];
}

const pathAsked = (params: URLSearchParams) => new URL(params.get('url') ?? ORIGIN).pathname;

/** Stands in for PageSpeed Insights and the Chrome UX Report API. */
function startGoogle(received: Received): Promise<Server> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${LOOPBACK}`);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/psi') {
      received.pagespeed.push(url.searchParams);
      const target = pathAsked(url.searchParams);
      if (target === '/products/alpha') {
        return json(200, pagespeedResponse({ lcpMs: 5200 }));
      }
      if (target === '/collections/all') {
        return json(200, pagespeedResponse({ lcpMs: 1900, cls: 0.31 }));
      }
      if (target === '/blogs/news/hello') {
        return json(200, pagespeedResponse({ error: 'FAILED_DOCUMENT_REQUEST' }));
      }
      // The home page has a bad moment first and is fast when it is asked again (S-019).
      const asked = received.pagespeed.filter((params) => pathAsked(params) === target).length;
      return json(
        200,
        pagespeedResponse(asked === 1 ? { lcpMs: 5200 } : { lcpMs: 1800, tbtMs: 120 }),
      );
    }
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as { url?: string; origin?: string };
      received.crux.push(body);
      if (body.origin) {
        return json(
          200,
          cruxResponse({ origin: body.origin }, { lcpMs: 2200, inpMs: 260, cls: '0.05' }),
        );
      }
      if (body.url && new URL(body.url).pathname === '/products/alpha') {
        return json(200, cruxResponse({ url: body.url }, { lcpMs: 4600, inpMs: 180, cls: '0.02' }));
      }
      return json(404, {
        error: { code: 404, message: 'chrome ux report data not found', status: 'NOT_FOUND' },
      });
    });
    return undefined;
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
}

describe('page performance (P7-04)', () => {
  let t: TestApp;
  let owner: TestUser;
  let google: Server;
  let worker: INestApplicationContext;
  let closeSite: () => Promise<void>;
  const received: Received = { pagespeed: [], crux: [] };
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    google = await startGoogle(received);
    const site = await startFixtureSite(SITE);
    closeSite = () => site.store.close();
    const base = `http://${LOOPBACK}:${(google.address() as AddressInfo).port}`;
    const overrides: ProviderOverrides = [
      ...site.workerOverrides,
      [APP_CONFIG, { ...testConfig(), pagespeedApiKey: KEY }],
      [PERFORMANCE_ENDPOINTS, { pagespeed: `${base}/psi`, crux: `${base}/crux` }],
    ];
    t = await createTestApp();
    worker = await createTestWorker(overrides);
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
    await closeSite();
    await new Promise((resolve) => google.close(resolve));
  });

  it('measures one page per template and judges real users first, then the lab', async () => {
    const project = await createProject(owner, ORIGIN);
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
      { timeoutMs: 60_000 },
    );
    expect(run.status).toBe('COMPLETED');
    expect(run.jobs.find((job) => job.jobType === 'performance-audit')?.status).toBe('COMPLETED');

    // Mobile lab runs with the key; CrUX asked for phones, per URL and for the origin. Pages that
    // stay slow or don't load are measured three times, one that turns out fast only until then.
    const asked = Map.groupBy(received.pagespeed, pathAsked);
    expect([...asked].map(([path, requests]) => [path, requests.length]).sort()).toEqual([
      ['/', 2],
      ['/blogs/news/hello', 3],
      ['/collections/all', 3],
      ['/products/alpha', 3],
    ]);
    // Real users' data doesn't change from one run to the next: asked once.
    expect(received.crux).toHaveLength(5);
    expect(
      received.pagespeed.every(
        (params) => params.get('strategy') === 'mobile' && params.get('key') === KEY,
      ),
    ).toBe(true);
    expect(received.crux).toContainEqual(
      expect.objectContaining({ origin: ORIGIN, formFactor: 'PHONE' }),
    );

    const issues = await t.prisma.issue.findMany({
      where: { projectId: project.id, ruleId: { startsWith: 'seo.performance.' } },
      select: { ruleId: true, pageUrl: true, severity: true, detail: true },
      orderBy: [{ ruleId: 'asc' }, { pageUrl: 'asc' }],
    });
    const url = (path: string) => new URL(path, ORIGIN).href;
    expect(
      issues.map(({ ruleId, pageUrl, severity, detail }) => [ruleId, pageUrl, severity, detail]),
    ).toEqual([
      ['seo.performance.cls', url('/collections/all'), 'HIGH', 'CLS 0.31 (poor; good ≤ 0.10)'],
      // Real users (4.6 s) win over the lab run (5.2 s) for the product page.
      ['seo.performance.lcp', url('/products/alpha'), 'HIGH', 'LCP 4.6 s (poor; good ≤ 2.5 s)'],
      ['seo.performance.opportunities', url('/'), 'LOW', '2 opportunities'],
      ['seo.performance.opportunities', url('/collections/all'), 'LOW', '2 opportunities'],
      ['seo.performance.opportunities', url('/products/alpha'), 'LOW', '2 opportunities'],
      ['seo.performance.origin_cwv', null, 'MEDIUM', 'INP 260 ms'],
      ['seo.performance.tbt', url('/collections/all'), 'HIGH', 'TBT 691 ms (poor; good ≤ 200 ms)'],
      ['seo.performance.tbt', url('/products/alpha'), 'HIGH', 'TBT 691 ms (poor; good ≤ 200 ms)'],
    ]);

    const job = await t.prisma.testJob.findFirstOrThrow({
      where: { testRunId: run.id, jobType: 'performance-audit' },
      select: { result: true },
    });
    const facts = (job.result as { facts: PerformanceFacts }).facts;
    expect(
      facts.pages.map((page) => [
        new URL(page.url).pathname,
        page.lab?.score ?? null,
        page.runs,
        page.error !== null,
      ]),
    ).toEqual([
      ['/', 47, 2, false],
      ['/products/alpha', 47, 3, false],
      ['/collections/all', 47, 3, false],
      ['/blogs/news/hello', null, 0, true],
    ]);
    expect(facts.origin).toMatchObject({ inpMs: 260, period: '2026-11-01 – 2026-11-28' });
  });
});
