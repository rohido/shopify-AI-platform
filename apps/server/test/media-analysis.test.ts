import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplicationContext } from '@nestjs/common';
import type { MediaFacts, ModuleResultsDto, StoreOverviewDto, TestRunDetailDto } from '@qa/core';
import { createMockCatalog, type MockShopify } from '@qa/shopify/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import { MEDIA_CDN } from '../src/modules/rule-engine/image-probe.service.js';
import { startShopifyMock } from './helpers/fixture-network.js';
import {
  createTestApp,
  createTestWorker,
  type ProviderOverrides,
  resetState,
  type TestApp,
  waitFor,
} from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

const SHOP = 'media-test.myshopify.com';
const TOKEN = `shpat_${'3d1a3d1a'.repeat(4)}`;
/** Its storefront refuses connections: only store data is audited. */
const SITE = 'media-store.com';
/** Stands in for the platform's image CDN (reserved .test TLD, plain HTTP in tests only). */
const CDN = 'cdn.media.test';
const LOOPBACK = '127.0.0.1';
const gid = (type: string, id: number) => `gid://shopify/${type}/${id}`;

/** A product-shot-like scene with crisp edges; `blur` softens it like an out-of-focus photo. */
function scene(seed: number, blur = 0): string {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const shapes = Array.from({ length: 9 }, () => {
    const x = Math.round(next() * 560);
    const y = Math.round(next() * 560);
    const size = Math.round(60 + next() * 180);
    return `<rect x="${x}" y="${y}" width="${size}" height="${Math.round(size * 0.7)}" fill="#22313f"/>`;
  }).join('');
  const filter = blur > 0 ? `<filter id="f"><feGaussianBlur stdDeviation="${blur}"/></filter>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">${filter}<rect width="800" height="800" fill="#f5f2ec"/><g${blur > 0 ? ' filter="url(#f)"' : ''}>${shapes}</g></svg>`;
}

/**
 * Every media item gets its own scene, except: product 2's photo is out of focus, and products 6
 * and 7 share one picture under two URLs.
 */
const imageFor = (product: number, media: number): string =>
  product === 2
    ? `http://${CDN}/img/blur-2.svg`
    : product === 6 || product === 7
      ? `http://${CDN}/img/shared.svg?copy=${product}`
      : `http://${CDN}/img/scene-${media}.svg`;

function startCdn(): Promise<Server> {
  const server = createServer((req, res) => {
    const name = /\/img\/([a-z]+)(?:-(\d+))?\.svg/.exec(req.url ?? '');
    if (!name) {
      res.writeHead(404).end();
      return;
    }
    const [, kind, seed] = name;
    const svg = kind === 'shared' ? scene(99) : scene(Number(seed ?? 0), kind === 'blur' ? 9 : 0);
    res.writeHead(200, {
      'content-type': 'image/svg+xml',
      'content-length': String(Buffer.byteLength(svg)),
    });
    res.end(req.method === 'HEAD' ? undefined : svg);
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK, () => resolve(server)));
}

function catalogue() {
  const catalog = createMockCatalog();
  for (const product of catalog.products) {
    const n = Number(/\/(\d+)$/.exec(String(product.lines[0]?.id ?? ''))?.[1]);
    for (const line of product.lines) {
      if (line.mediaContentType === 'IMAGE' && line.image) {
        const media = Number(/\/(\d+)$/.exec(String(line.id))?.[1]);
        line.image = { ...(line.image as object), url: imageFor(n, media) };
      }
    }
  }
  return catalog;
}

describe('downloaded image analysis (P8-04)', () => {
  let t: TestApp;
  let owner: TestUser;
  let mock: MockShopify;
  let cdn: Server;
  let worker: INestApplicationContext;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    let overrides: ProviderOverrides;
    ({ mock, overrides } = await startShopifyMock(SHOP, {
      legacyTokens: [TOKEN],
      catalog: catalogue(),
    }));
    cdn = await startCdn();
    t = await createTestApp(overrides);
    worker = await createTestWorker([
      [
        CRAWLER_NETWORK_OPTIONS,
        {
          connectOverrides: {
            [SHOP]: { host: LOOPBACK, port: mock.port },
            [SITE]: { host: LOOPBACK, port: 1 },
            [CDN]: { host: LOOPBACK, port: (cdn.address() as AddressInfo).port },
          },
        },
      ],
      [MEDIA_CDN, { hosts: [CDN], protocols: ['http:'] }],
    ]);
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
    await mock.close();
    await new Promise((resolve) => cdn.close(resolve));
  });

  it('downloads product images, then flags the blurry one and the shared picture', async () => {
    const project = await createProject(owner, `https://${SITE}`);
    await owner.agent
      .post(`${API}/projects/${project.id}/store/token`)
      .set(org())
      .send({ shopDomain: SHOP, accessToken: TOKEN })
      .expect(201);
    await waitFor(async () => {
      const overview = (
        await owner.agent.get(`${API}/projects/${project.id}/store`).set(org()).expect(200)
      ).body as StoreOverviewDto;
      return overview.connection?.lastSync?.status === 'COMPLETED' ? overview : undefined;
    });
    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({ modules: ['CONTENT'] })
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

    const issues = await t.prisma.issue.findMany({
      where: {
        projectId: project.id,
        ruleId: {
          in: [
            'content.media.blurry',
            'content.media.duplicate_across_products',
            'content.media.duplicate_in_gallery',
          ],
        },
      },
      select: { ruleId: true, entityKey: true, detail: true },
      orderBy: { ruleId: 'asc' },
    });
    expect(issues.map(({ ruleId, entityKey }) => [ruleId, entityKey])).toEqual([
      ['content.media.blurry', gid('MediaImage', 20)],
      ['content.media.duplicate_across_products', `duplicate-image:${gid('MediaImage', 60)}`],
    ]);
    expect(issues[0]?.detail).toMatch(/^Its crispest edges are \d+\.\d px wide/);
    expect(issues[1]?.detail).toBe('The same picture on 2 products');

    const results = (
      await owner.agent.get(`${API}/test-runs/${run.id}/results/CONTENT`).set(org()).expect(200)
    ).body as ModuleResultsDto;
    const facts = results.facts.find(
      (entry): entry is MediaFacts => entry.kind === 'CONTENT_MEDIA',
    );
    // The main image of 12 live products (product 4 has none, product 8 is a draft), plus
    // product 12's second image.
    expect(facts).toMatchObject({ analysedImages: 13, blurryImages: 1, duplicatePictures: 1 });
  });
});
