import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { TestRunDetailDto, UiCaptureDto, UxResultDto } from '@qa/core';
import { issueFingerprint } from '@qa/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const SITE = 'company-site.com';
const LOOPBACK = '127.0.0.1';

const page = (title: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="icon" href="data:,"></head><body style="margin:0;font:16px/1.5 sans-serif"><header style="display:flex;gap:16px;padding:16px"><a href="/" style="padding:12px 0">Company</a><a href="/work" style="padding:12px 0">Work</a><a href="/about" style="padding:12px 0">About</a></header><main style="padding:16px"><h1>${title}</h1></main></body></html>`;
const PAGES: Record<string, string> = {
  '/': page('What we do'),
  '/work': page('Our work'),
  '/about': page('About us'),
};

describe('a website without a shop', () => {
  let site: Server;
  let t: TestApp;
  let worker: INestApplicationContext;
  let owner: TestUser;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    // Like many single-page sites it answers every address, also a cart it doesn't have.
    site = createServer(({ url = '/' }, response) => {
      const body = PAGES[url];
      response.writeHead(/\.(txt|xml)$/.test(url) ? 404 : 200, { 'content-type': 'text/html' });
      response.end(body ?? '<!doctype html><title>Company</title><div id="root"></div>');
    });
    await new Promise<void>((resolve) => site.listen(0, LOOPBACK, resolve));
    t = await createTestApp();
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    const { port } = site.address() as AddressInfo;
    worker = await createTestWorker([
      [CRAWLER_NETWORK_OPTIONS, { connectOverrides: { [SITE]: { host: LOOPBACK, port } } }],
    ]);
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await new Promise((resolve) => site?.close(resolve));
  });

  it('is audited as a website: no cart, no search, and no issues with either', async () => {
    const project = await createProject(owner, `http://${SITE}`);
    // What an earlier audit said about a search that was never there.
    const entityKey = 'ux:search.results@desktop';
    const runId = randomUUID();
    await t.prisma.issue.create({
      data: {
        organizationId: owner.orgId,
        projectId: project.id,
        ruleId: 'ux.search.results',
        module: 'UX',
        category: 'UX',
        severity: 'MEDIUM',
        findingType: 'DEFECT',
        title: 'Search finds nothing',
        description: '',
        recommendation: '',
        entityType: 'SITE',
        entityKey,
        fingerprint: issueFingerprint(project.id, 'ux.search.results', entityKey),
        firstSeenRunId: runId,
        lastSeenRunId: runId,
      },
    });
    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['UI', 'UX'], configuration: { includeExternalLinks: false } })
      .expect(202);
    const { id } = started.body as { id: string };
    const run = await waitFor(
      async () => {
        const { body } = await owner.agent.get(`${API}/test-runs/${id}`).set(org());
        const detail = body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(detail.status) ? detail : undefined;
      },
      { timeoutMs: 120_000 },
    );
    expect(run.status).toBe('COMPLETED');

    const captures = (
      await owner.agent.get(`${API}/test-runs/${id}/ui-captures`).set(org()).expect(200)
    ).body as UiCaptureDto[];
    expect([...new Set(captures.map(({ pageUrl }) => new URL(pageUrl).pathname))].sort()).toEqual([
      '/',
      '/about',
      '/work',
    ]);

    const results = (
      await owner.agent.get(`${API}/test-runs/${id}/ux-results`).set(org()).expect(200)
    ).body as UxResultDto[];
    const status = new Map(results.map((result) => [result.testId, result.status]));
    expect(status.get('nav.links_resolve')).toBe('PASSED');
    expect(status.get('nav.mobile_menu')).toBe('PASSED');
    expect(status.get('cart.add_to_cart')).toBe('SKIPPED');
    expect(results.find(({ testId }) => testId === 'search.results')?.actual).toContain('no shop');
    expect([...status.values()]).not.toContain('FAILED');
    expect([...status.values()]).not.toContain('ERRORED');

    const issue = await t.prisma.issue.findFirstOrThrow({
      where: { projectId: project.id, ruleId: 'ux.search.results' },
    });
    expect(issue.status).toBe('VERIFIED');
  }, 180_000);
});
