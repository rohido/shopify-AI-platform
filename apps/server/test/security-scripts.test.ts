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

/** A storefront of its own: a theme script that leaks, its source map, and scripts not ours. */
const SITE = 'script-store.com';
const THEME = '/cdn/shop/t/1/assets/theme.js';
const MAP = `${THEME}.map`;
const PLATFORM = '/cdn/shopifycloud/perf/kit.js';
/** Fixtures are assembled at runtime so repository secret scanners don't flag them. */
const fake = (...parts: string[]) => parts.join('');
function randomish(length: number, alphabet: string, seed: number): string {
  let state = seed;
  let text = '';
  for (let i = 0; i < length; i++) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    text += alphabet[Math.floor((state / 2_147_483_648) * alphabet.length)];
  }
  return text;
}
const ADMIN_TOKEN = fake('shp', 'at_', randomish(32, '0123456789abcdef', 3));
const STRIPE_KEY = fake(
  'sk_',
  'live_',
  randomish(32, '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', 9),
);

const HOME = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Script store</title>
<script src="${THEME}?v=3" defer></script>
<script src="${PLATFORM}" defer></script>
<script src="https://widgets.example.org/widget.js" defer></script>
</head><body><main><h1>Script store</h1></main></body></html>`;

function startSite(): Promise<{ server: Server; port: number; requests: string[] }> {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    requests.push(path);
    const send = (status: number, type: string, body: string, headers = {}) => {
      res.writeHead(status, { 'content-type': type, ...headers });
      res.end(body);
    };
    if (path === '/') {
      return send(200, 'text/html; charset=utf-8', HOME, { 'powered-by': 'Shopify' });
    }
    if (path === THEME) {
      return send(
        200,
        'application/javascript',
        `window.cfg = { adminToken: "${ADMIN_TOKEN}" };\n//# sourceMappingURL=theme.js.map\n`,
      );
    }
    if (path === MAP) {
      return send(
        200,
        'application/json',
        JSON.stringify({
          version: 3,
          sources: ['src/payments.ts', 'src/ui.ts'],
          sourcesContent: [`export const stripe = "${STRIPE_KEY}";`, null],
        }),
      );
    }
    if (path === PLATFORM) {
      return send(200, 'application/javascript', 'void 0;');
    }
    send(404, 'text/plain', 'Not found');
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port, requests }),
    ),
  );
}

describe('the site’s own scripts at the STANDARD scan level (P11-02)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let site: Awaited<ReturnType<typeof startSite>>;
  let owner: TestUser;
  let project: ProjectDto;
  const org = () => ({ 'x-organization-id': owner.orgId });
  const asked = (path: string) => site.requests.filter((request) => request === path).length;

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
  const issues = () =>
    t.prisma.issue.findMany({
      where: { projectId: project.id, module: 'SECURITY', ruleId: { startsWith: 'sec.exposure.' } },
      orderBy: { title: 'asc' },
    });

  it('reads the theme’s scripts and their source map, and reports what they leak, redacted', async () => {
    const results = await audit('STANDARD');
    expect(results.facts[0]).toMatchObject({
      kind: 'SECURITY',
      scanLevel: 'STANDARD',
      scripts: { scanned: 1, sourceMaps: 1, skipped: 0 },
    });
    const found = await issues();
    expect(found.map((issue) => [issue.title, issue.severity, issue.findingType])).toEqual([
      ['Shopify Admin API access token exposed in a script', 'CRITICAL', 'DEFECT'],
      ['Source map published for theme.js', 'LOW', 'RECOMMENDATION'],
      ['Stripe live secret key exposed in a source map', 'CRITICAL', 'DEFECT'],
    ]);
    // Only prefixes and hashes are stored, never the values.
    const stored = JSON.stringify(
      await t.prisma.issue.findMany({
        where: { projectId: project.id },
        include: { occurrences: true },
      }),
    );
    expect(stored).not.toContain(ADMIN_TOKEN.slice(6));
    expect(stored).not.toContain(STRIPE_KEY.slice(8));
    // The theme's script and its map once each; the platform's and the app's code never.
    expect([asked(THEME), asked(MAP), asked(PLATFORM)]).toEqual([1, 1, 0]);
  });

  it('reads no script at the passive level, and leaves what it can’t see open', async () => {
    const before = [asked(THEME), asked(MAP)];
    const results = await audit('PASSIVE');
    expect(results.facts[0]).toMatchObject({ scanLevel: 'PASSIVE', scripts: null });
    expect([asked(THEME), asked(MAP)]).toEqual(before);
    // Scripts this audit didn't read can't vouch that their findings are gone.
    expect((await issues()).map((issue) => issue.status)).toEqual(['OPEN', 'OPEN', 'OPEN']);
  });
});
