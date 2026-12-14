import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { ModuleResultsDto, ProjectDto, TestRunDetailDto } from '@qa/core';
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

/** A self-hosted shop that publishes its environment file and Git repository by mistake. */
const SITE = 'self-hosted-shop.com';
/** Fixtures are assembled at runtime so repository secret scanners don't flag them. */
const STRIPE_KEY = ['sk_', 'live_', '9fQ2xL7vK3mN8pR4tW6yZ1bC5dE0gH2j'].join('');
const DATABASE_URL = 'postgres://shop:hunter2@db.internal/shop';
const ENV = `APP_NAME=shop\nDATABASE_URL=${DATABASE_URL}\nSTRIPE_KEY=${STRIPE_KEY}\n`;
const GIT_CONFIG =
  '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = git@example.org:shop.git\n';
/** Like many single-page apps: every unknown path answers 200 with the app's page. */
const APP_PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title></head><body><main><h1>Shop</h1></main></body></html>';

function startSite() {
  const state = { shopify: false, requests: [] as string[] };
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    state.requests.push(path);
    const send = (type: string, body: string, headers: Record<string, string> = {}) => {
      res.writeHead(200, { 'content-type': type, ...headers });
      res.end(body);
    };
    if (path === '/.env') {
      return send('text/plain', ENV);
    }
    if (path === '/.git/config') {
      return send('text/plain', GIT_CONFIG);
    }
    send('text/html; charset=utf-8', APP_PAGE, state.shopify ? { 'powered-by': 'Shopify' } : {});
  });
  return new Promise<{ server: Server; port: number; state: typeof state }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port, state }),
    ),
  );
}

describe('sensitive files at the STANDARD scan level (P11-03)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let site: Awaited<ReturnType<typeof startSite>>;
  let owner: TestUser;
  let project: ProjectDto;
  const org = () => ({ 'x-organization-id': owner.orgId });
  const asked = (path: string) => site.state.requests.filter((request) => request === path).length;

  beforeAll(async () => {
    site = await startSite();
    t = await createTestApp();
    await resetState(t);
    worker = await createTestWorker([
      [
        CRAWLER_NETWORK_OPTIONS,
        { connectOverrides: { [SITE]: { host: '127.0.0.1', port: site.port } } },
      ],
    ]);
    owner = await registerUser(t.http, 'Owner');
    project = await createProject(owner, `http://${SITE}`);
    await t.prisma.project.update({
      where: { id: project.id },
      data: {
        verificationStatus: 'VERIFIED',
        verificationMethod: 'DNS_TXT',
        verifiedAt: new Date(),
      },
    });
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await new Promise((resolve) => site?.server.close(resolve));
  });

  async function audit(securityScanLevel: string): Promise<ModuleResultsDto> {
    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({
        modules: ['SECURITY'],
        configuration: { securityScanLevel, includeExternalLinks: false },
      })
      .expect(202);
    await waitFor(
      async () => {
        const run = (await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()))
          .body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(run.status) ? run : undefined;
      },
      { timeoutMs: 60_000 },
    );
    return (
      await owner.agent.get(`${API}/test-runs/${started.body.id}/results/SECURITY`).set(org())
    ).body as ModuleResultsDto;
  }
  const fileIssues = () =>
    t.prisma.issue.findMany({
      where: { projectId: project.id, ruleId: 'sec.exposure.sensitive_file' },
      orderBy: { title: 'asc' },
    });

  it('asks for no file at the passive level', async () => {
    const results = await audit('PASSIVE');
    expect(results.facts[0]).toMatchObject({ scanLevel: 'PASSIVE', files: null });
    expect(asked('/.env')).toBe(0);
  });

  it('finds the files really published, not the page every path answers with', async () => {
    const results = await audit('STANDARD');
    expect(results.facts[0]).toMatchObject({ files: { probed: 11, exposed: 2 } });
    expect((await fileIssues()).map((issue) => [issue.title, issue.severity])).toEqual([
      ['Environment file publicly readable at /.env', 'CRITICAL'],
      ['Git repository configuration publicly readable at /.git/config', 'HIGH'],
    ]);
    // Names and redacted credentials only.
    const stored = JSON.stringify(
      await t.prisma.issue.findMany({
        where: { projectId: project.id },
        include: { occurrences: true },
      }),
    );
    expect(stored).toContain('DATABASE_URL=…');
    expect(stored).not.toContain(DATABASE_URL);
    expect(stored).not.toContain(STRIPE_KEY.slice(8));
    expect([asked('/.env'), asked('/.git/config'), asked('/phpinfo.php')]).toEqual([1, 1, 1]);
  });

  it('leaves a platform-hosted storefront’s paths alone, and its findings open', async () => {
    site.state.shopify = true;
    const before = asked('/.env');
    const results = await audit('STANDARD');
    expect(results.facts[0]).toMatchObject({ platformManaged: true, files: null });
    expect(asked('/.env')).toBe(before);
    expect((await fileIssues()).map((issue) => issue.status)).toEqual(['OPEN', 'OPEN']);
  });
});
