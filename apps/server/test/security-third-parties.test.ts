import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { ModuleResultsDto, ProjectDto, SecurityFacts, TestRunDetailDto } from '@qa/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import {
  createTestApp,
  createTestWorker,
  resetState,
  type TestApp,
  testConfig,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

/** The store, the third parties its pages load, and a blocklist feed: one server behind them. */
const SITE = 'third-party-shop.com';
const VENDOR = 'static.klaviyo.com';
const STRANGER = 'widgets.example.org';
const LOOKALIKE = 'stripe-js.com';
const BLOCKED = 'blocked.example.net';
const FEED = 'feeds.example.net';
const SCRIPT_BYTES = 2_048;

function startSite() {
  const state = { scripts: [VENDOR] as string[] };
  const server: Server = createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0];
    if (host === FEED) {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`# test feed\n0.0.0.0 ${BLOCKED}\n`);
      return;
    }
    if (host !== SITE) {
      // A third party's script: its size is all the audit asks for.
      res.writeHead(200, {
        'content-type': 'application/javascript',
        'content-length': String(SCRIPT_BYTES),
      });
      res.end(req.method === 'HEAD' ? undefined : 'x'.repeat(SCRIPT_BYTES));
      return;
    }
    const tags = state.scripts
      // Plain HTTP like the rest of this fixture (no TLS here).
      .map((script) => `<script src="http://${script}/app.js" defer></script>`)
      .join('');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'powered-by': 'Shopify' });
    res.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title>${tags}</head><body><h1>Shop</h1></body></html>`,
    );
  });
  return new Promise<{ server: Server; port: number; state: typeof state }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port, state }),
    ),
  );
}

describe('third-party risk (P11-04)', () => {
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
    const config = testConfig();
    const to = { host: '127.0.0.1', port: site.port };
    worker = await createTestWorker([
      [
        APP_CONFIG,
        {
          ...config,
          securityThirdParty: {
            ...config.securityThirdParty,
            blocklistUrl: `http://${FEED}/feed.txt`,
          },
        },
      ],
      [
        CRAWLER_NETWORK_OPTIONS,
        {
          connectOverrides: Object.fromEntries(
            [SITE, VENDOR, STRANGER, LOOKALIKE, BLOCKED, FEED].map((host) => [host, to]),
          ),
        },
      ],
    ]);
    owner = await registerUser(t.http, 'Owner');
    project = await createProject(owner, `http://${SITE}`);
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await new Promise((resolve) => site?.server.close(resolve));
  });

  async function audit(): Promise<SecurityFacts> {
    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['SECURITY'], configuration: { includeExternalLinks: false } })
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
    const [facts] = results.facts;
    if (facts?.kind !== 'SECURITY') {
      throw new Error('No security facts');
    }
    return facts;
  }
  const issues = (ruleId: string) =>
    t.prisma.issue.findMany({
      where: { projectId: project.id, ruleId },
      orderBy: { title: 'asc' },
    });

  it('takes the first audit as the baseline: everything known, nothing new', async () => {
    const facts = await audit();
    expect(facts.thirdParties.find((party) => party.host === VENDOR)).toMatchObject({
      vendor: 'Klaviyo',
      category: 'MARKETING',
      isNew: false,
      firstSeen: null,
      bytes: SCRIPT_BYTES,
    });
    expect(await issues('sec.third_party.new_domain')).toEqual([]);
    expect(await t.prisma.thirdPartyHost.count({ where: { projectId: project.id } })).toBe(1);
  });

  it('warns about domains since the baseline, and about the suspicious ones', async () => {
    site.state.scripts = [VENDOR, STRANGER, LOOKALIKE, BLOCKED];
    const facts = await audit();
    const party = (host: string) => facts.thirdParties.find((candidate) => candidate.host === host);
    expect(party(VENDOR)).toMatchObject({ isNew: false, firstSeen: expect.any(String) });
    expect(party(STRANGER)).toMatchObject({ isNew: true, category: 'UNKNOWN', suspicious: [] });
    expect(party(LOOKALIKE)?.suspicious).toEqual([
      expect.stringContaining('uses the name of Stripe'),
    ]);
    expect((await issues('sec.third_party.new_domain')).map((i) => [i.title, i.severity])).toEqual([
      [`New third-party domain: ${BLOCKED}`, 'HIGH'],
      [`New third-party domain: ${LOOKALIKE}`, 'HIGH'],
      [`New third-party domain: ${STRANGER}`, 'HIGH'],
    ]);
    expect(
      (await issues('sec.third_party.suspicious_source')).map((i) => [i.title, i.severity]),
    ).toEqual([
      [`Known malicious script domain: ${BLOCKED}`, 'CRITICAL'],
      [`Suspicious script domain: ${LOOKALIKE}`, 'HIGH'],
    ]);
  });

  it('warns about a new domain once: the next audit knows it', async () => {
    await audit();
    expect(
      (await issues('sec.third_party.new_domain')).every((issue) => issue.status === 'VERIFIED'),
    ).toBe(true);
    // Suspicious stays suspicious.
    expect(
      (await issues('sec.third_party.suspicious_source')).map((issue) => issue.status),
    ).toEqual(['OPEN', 'OPEN']);
  });
});
