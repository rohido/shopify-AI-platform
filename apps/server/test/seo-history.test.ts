import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { RunComparisonDto, TestRunDetailDto } from '@qa/core';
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

const SITE = 'changing-store.com';
const ORIGIN = `http://${SITE}`;
/** Test servers bind to IPv4 loopback only; the crawler reaches them through connect overrides. */
const LOOPBACK = '127.0.0.1';
const url = (path: string) => new URL(path, ORIGIN).href;

/** The storefront between audits: the second audit sees it after these edits. */
const state = {
  edited: false,
};

function html(path: string, title: string, extra = ''): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<meta name="description" content="${title} — a page of the changing store with plenty of detail.">${extra}
${extra.includes('rel="canonical"') ? '' : `<link rel="canonical" href="${url(path)}">`}</head>
<body><main><h1>${title}</h1><p>Content of ${title}.</p></main></body></html>`;
}

function page(path: string): { status: number; body: string } | null {
  const links = state.edited
    ? ['/products/a', '/products/b', '/pages/c', '/pages/d', '/pages/e', '/pages/f']
    : ['/products/a', '/products/b', '/pages/c', '/pages/d', '/pages/e', '/pages/g'];
  switch (path) {
    case '/':
      return {
        status: 200,
        body: html('/', 'Home', '').replace(
          '</main>',
          `${links.map((href) => `<a href="${href}">${href}</a>`).join('')}</main>`,
        ),
      };
    case '/products/a':
      return state.edited
        ? { status: 404, body: html(path, 'Not found') }
        : { status: 200, body: html(path, 'Product A') };
    case '/products/b':
      return {
        status: 200,
        body: html(path, state.edited ? 'Product B — new season' : 'Product B'),
      };
    case '/pages/c':
      return {
        status: 200,
        body: html(path, 'Page C', state.edited ? '<meta name="robots" content="noindex">' : ''),
      };
    case '/pages/d':
      return {
        status: 200,
        body: html(
          path,
          'Page D',
          state.edited ? `<link rel="canonical" href="${url('/pages/e')}">` : '',
        ),
      };
    case '/pages/e':
      return { status: 200, body: html(path, 'Page E') };
    case '/pages/f':
      return state.edited ? { status: 200, body: html(path, 'Page F') } : null;
    case '/pages/g':
      return { status: 200, body: html(path, 'Page G') };
    default:
      return null;
  }
}

function startStorefront(): Promise<Server> {
  const server = createServer((req, res) => {
    const result = page(new URL(req.url ?? '/', ORIGIN).pathname);
    res.writeHead(result?.status ?? 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : (result?.body ?? 'Not found'));
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
}

describe('historical SEO comparison (P7-05)', () => {
  let t: TestApp;
  let owner: TestUser;
  let storefront: Server;
  let worker: INestApplicationContext;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    storefront = await startStorefront();
    t = await createTestApp();
    const address = storefront.address() as AddressInfo;
    worker = await createTestWorker([
      [
        CRAWLER_NETWORK_OPTIONS,
        { connectOverrides: { [SITE]: { host: address.address, port: address.port } } },
      ],
    ]);
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
    await new Promise((resolve) => storefront.close(resolve));
  });

  async function audit(projectId: string): Promise<string> {
    const started = await owner.agent
      .post(`${API}/projects/${projectId}/test-runs`)
      .set(org())
      .send({ modules: ['SEO'], configuration: { includeExternalLinks: false } })
      .expect(202);
    await waitFor(
      async () => {
        const detail = (
          await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()).expect(200)
        ).body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(detail.status) ? detail : undefined;
      },
      { timeoutMs: 60_000 },
    );
    return started.body.id as string;
  }

  it('lists the pages that broke, left the index or changed between two audits', async () => {
    const project = await createProject(owner, ORIGIN);
    await audit(project.id);
    state.edited = true;
    const second = await audit(project.id);

    const comparison = (
      await owner.agent.get(`${API}/test-runs/${second}/results/comparison`).set(org()).expect(200)
    ).body as RunComparisonDto;
    const seo = comparison.seo;
    expect(seo).toMatchObject({ statusesKnown: true, missingPagesJudged: true });
    expect(seo?.newErrors).toEqual([
      { url: url('/products/a'), before: 'HTTP 200', after: 'HTTP 404' },
    ]);
    expect(seo?.lostIndexability).toEqual([
      { url: url('/pages/c'), before: 'indexable', after: 'noindex' },
      { url: url('/pages/d'), before: 'indexable', after: 'canonical points to /pages/e' },
      { url: url('/products/a'), before: 'indexable', after: 'HTTP 404' },
    ]);
    expect(seo?.titleChanges).toEqual([
      { url: url('/products/b'), before: 'Product B', after: 'Product B — new season' },
    ]);
    expect(seo?.canonicalChanges).toEqual([
      { url: url('/pages/d'), before: url('/pages/d'), after: url('/pages/e') },
    ]);
    expect(seo?.newPages).toEqual([url('/pages/f')]);
    expect(seo?.missingPages).toEqual([url('/pages/g')]);
    expect(seo?.recovered).toEqual([]);
  });
});
