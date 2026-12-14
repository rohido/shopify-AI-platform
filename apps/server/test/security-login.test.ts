import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { ModuleResultsDto, ProjectDto, SecurityFacts, TestRunDetailDto } from '@qa/core';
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

/** A self-hosted shop with its own login page and a careless CORS setup. */
const SITE = 'self-hosted-login.com';
/** Where the shop hands partner logins; never resolvable in tests, and never asked. */
const IDENTITY_HOST = 'identity.example';

const html = (body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title></head><body>${body}</body></html>`;
const HOME = html(
  '<main><h1>Shop</h1><a href="/account">Log in</a> <a href="/partners/login">Partners</a></main>',
);
const LOGIN = html(
  '<main><h1>Log in</h1><form method="post" action="/account/login"><input type="email" name="email"><input type="password" name="password"><button>Log in</button></form></main>',
);

function startSite() {
  const state = {
    framed: true,
    requests: [] as { method: string; url: string }[],
  };
  const server: Server = createServer((req, res) => {
    const url = req.url ?? '/';
    state.requests.push({ method: req.method ?? 'GET', url });
    const path = url.split('?')[0] ?? '/';
    const page = (body: string, headers: Record<string, string> = {}) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
      res.end(body);
    };
    const redirect = (location: string) => {
      res.writeHead(302, { location });
      res.end();
    };
    if (path === '/account') {
      return redirect('/account/login');
    }
    if (path === '/partners/login') {
      return redirect(`http://${IDENTITY_HOST}/authorize`);
    }
    if (path === '/account/login') {
      return page(LOGIN, {
        'x-ratelimit-limit': '10',
        ...(state.framed ? {} : { 'content-security-policy': "frame-ancestors 'self'" }),
      });
    }
    if (path === '/') {
      return page(HOME, {
        'access-control-allow-origin': 'null',
        'access-control-allow-credentials': 'true',
      });
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  return new Promise<{ server: Server; port: number; state: typeof state }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port, state }),
    ),
  );
}

describe('login pages, CORS and rate limits (P11-05)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let site: Awaited<ReturnType<typeof startSite>>;
  let owner: TestUser;
  let project: ProjectDto;
  const org = () => ({ 'x-organization-id': owner.orgId });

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

  async function audit(securityScanLevel: string): Promise<SecurityFacts> {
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
    const results = (
      await owner.agent.get(`${API}/test-runs/${started.body.id}/results/SECURITY`).set(org())
    ).body as ModuleResultsDto;
    return results.facts[0] as SecurityFacts;
  }
  const issue = (ruleId: string) =>
    t.prisma.issue.findFirst({ where: { projectId: project.id, ruleId } });

  it('judges CORS and sees rate limits from the crawl alone at the passive level', async () => {
    const facts = await audit('PASSIVE');
    expect(facts.login).toBeNull();
    expect(facts.cors).toMatchObject({ origins: ['null'], credentials: true });
    expect(facts.rateLimits?.announced).toEqual([
      { name: 'x-ratelimit-limit', value: '10', url: `http://${SITE}/account/login` },
    ]);
    expect(await issue('sec.headers.cors')).toMatchObject({
      title: 'CORS trusts the "null" origin',
      severity: 'HIGH',
      status: 'OPEN',
    });
    expect(await issue('sec.login.frame_protection')).toBeNull();
  });

  it('reads login pages at the standard level, without sending anything a visitor wouldn’t', async () => {
    const facts = await audit('STANDARD');
    expect(facts.login).toEqual({
      candidates: 3,
      pages: [{ url: `http://${SITE}/account/login`, framable: true }],
      offSite: [IDENTITY_HOST],
    });
    expect(await issue('sec.login.frame_protection')).toMatchObject({
      severity: 'MEDIUM',
      status: 'OPEN',
      pageUrl: `http://${SITE}/account/login`,
    });
    // Plain page loads only: no form submitted, nothing added to any address.
    expect(site.state.requests.filter((request) => request.method !== 'GET')).toEqual(
      site.state.requests.filter((request) => request.method === 'HEAD'),
    );
    expect(site.state.requests.filter((request) => request.url.includes('?'))).toEqual([]);
  });

  it('closes the finding once the login page refuses frames', async () => {
    site.state.framed = false;
    const facts = await audit('STANDARD');
    expect(facts.login?.pages).toEqual([{ url: `http://${SITE}/account/login`, framable: false }]);
    expect((await issue('sec.login.frame_protection'))?.status).not.toBe('OPEN');
  });
});
