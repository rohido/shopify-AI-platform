import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { SeoFacts, TestRunDetailDto } from '@qa/core';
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

const SITE = 'copy-store.com';
const ORIGIN = `http://${SITE}`;
/** Test servers bind to IPv4 loopback only; the crawler reaches them through connect overrides. */
const LOOPBACK = '127.0.0.1';
const url = (path: string) => new URL(path, ORIGIN).href;

const CARE = ' Machine wash cold and line dry to keep the fabric soft for years to come.';
const LINEN =
  'Cut from breathable European flax, this shirt softens with every wash and keeps you cool through long summer days. The relaxed fit, mother of pearl buttons and a curved hem make it easy to wear tucked or loose, from the beach to dinner.' +
  CARE;
const HAT =
  'Knitted from soft merino wool, this beanie traps warmth without bulk and stretches to fit comfortably over any hairstyle. Ribbed cuffs fold up or down, and the yarn resists odour, so it stays fresh on long winter hikes and city commutes alike.' +
  CARE;
const OVERSHIRT =
  'Made from soft brushed cotton, this overshirt layers easily over tees and keeps its shape after every wash. Horn buttons, two chest pockets and a boxy fit make it the easy choice for cool autumn evenings and weekend walks.' +
  CARE;
/** Theme sections on every product page: boilerplate, never the page's own text. */
const THEME = `<p>Free shipping on orders over fifty dollars, easy thirty day returns and a two year warranty on every product we make in our own workshop.</p>
<p>You may also like these pieces from the same collection, chosen for you by our team.</p><button>Add to cart</button>`;

const PRODUCTS: Record<string, string> = {
  linen: LINEN,
  hemp: LINEN.replace('European flax', 'organic hemp'), // name swapped: near-duplicate
  hat: HAT,
  'hat-copy': HAT, // published twice: duplicate
  overshirt: OVERSHIRT,
  sock: 'Soft cotton socks in three colours.', // thin
};
const ABOUT = Array.from(
  { length: 12 },
  (_, i) =>
    `We started the workshop in a small garage and grew one honest product at a time, number ${i}.`,
).join(' ');
const STORY = Array.from(
  { length: 12 },
  (_, i) =>
    `Every fabric is tested against daily wear before it reaches the shop floor, check ${i}.`,
).join(' ');

function html(path: string, title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} — Copy Store</title>
<meta name="description" content="${title} at Copy Store with free shipping and easy returns on every order.">
<link rel="canonical" href="${url(path)}"></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
}

function page(path: string): string | null {
  if (path === '/') {
    const links = [
      ...Object.keys(PRODUCTS).map((handle) => `/products/${handle}`),
      '/pages/about',
      '/pages/story',
    ];
    return html('/', 'Home', links.map((href) => `<a href="${href}">${href}</a>`).join(''));
  }
  const handle = /^\/products\/([\w-]+)$/.exec(path)?.[1];
  const description = handle ? PRODUCTS[handle] : undefined;
  if (handle && description) {
    return html(path, handle, `<p>${description}</p>${THEME}`);
  }
  if (path === '/pages/about') {
    return html(path, 'About', `<p>${ABOUT}</p>`);
  }
  if (path === '/pages/story') {
    return html(path, 'Story', `<p>${STORY}</p>`);
  }
  return null;
}

function startStorefront(): Promise<Server> {
  const server = createServer((req, res) => {
    const body = page(new URL(req.url ?? '/', ORIGIN).pathname);
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : (body ?? 'Not found'));
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
}

describe('duplicate and thin content (P7-03)', () => {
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

  it('judges each page on its own text, with theme sections removed', async () => {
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

    const issues = await t.prisma.issue.findMany({
      where: { projectId: project.id, ruleId: { startsWith: 'seo.content.' } },
      select: {
        ruleId: true,
        pageUrl: true,
        detail: true,
        occurrences: { select: { evidence: true } },
      },
      orderBy: { ruleId: 'asc' },
    });
    const pagesOf = (ruleId: string): string[] => {
      const evidence = issues.find((issue) => issue.ruleId === ruleId)?.occurrences[0]?.evidence as
        | { items?: string[] }[]
        | undefined;
      return [...(evidence?.find((item) => item.items)?.items ?? [])].sort();
    };
    expect(issues.map((issue) => issue.ruleId)).toEqual([
      'seo.content.duplicate',
      'seo.content.near_duplicate',
      'seo.content.thin',
    ]);
    expect(pagesOf('seo.content.duplicate')).toEqual([
      url('/products/hat'),
      url('/products/hat-copy'),
    ]);
    expect(pagesOf('seo.content.near_duplicate')).toEqual([
      url('/products/hemp'),
      url('/products/linen'),
    ]);
    expect(issues.find((issue) => issue.ruleId === 'seo.content.thin')).toMatchObject({
      pageUrl: url('/products/sock'),
      detail: '6 words of its own (minimum 50)',
    });

    const job = await t.prisma.testJob.findFirstOrThrow({
      where: { testRunId: run.id, jobType: 'seo-audit' },
      select: { result: true },
    });
    expect((job.result as { facts: SeoFacts }).facts.content).toMatchObject({
      duplicateClusters: 1,
      nearDuplicateClusters: 1,
      templates: expect.arrayContaining([
        { pageType: 'PRODUCT', pages: 6, medianOwnWords: 57, thin: 1 },
      ]),
    });
  });
});
