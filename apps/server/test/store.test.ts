import { createHmac } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import {
  type ApiErrorBody,
  type OAuthStartDto,
  type Paginated,
  QUEUES,
  SHOPIFY_SYNC_JOB_TYPE,
  STORE_SYNC_JOB,
  type StoreConnectionDto,
  type StoreLocationDto,
  type StoreOverviewDto,
  type StoreProductDto,
  type TestRunDetailDto,
} from '@qa/core';
import type { MockShopify } from '@qa/shopify/testing';
import { DelayedError, type Job } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_CONFIG } from '../src/common/config/app-config.js';
import { CRAWLER_NETWORK_OPTIONS } from '../src/common/crawler/crawler-network.module.js';
import { QueueService } from '../src/common/queue/queue.service.js';
import { withLock } from '../src/common/redis/lock.js';
import { StoreSyncHandler } from '../src/modules/store/store-sync.handler.js';
import { startFixtureSite, startShopifyMock } from './helpers/fixture-network.js';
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

const SHOP = 'store-test.myshopify.com';
const LEGACY_TOKEN = `shpat_${'a1b2c3d4'.repeat(4)}`;
const OUTBOUND = ['203.0.113.7', '198.51.100.0/24'];

describe('Shopify store integration', () => {
  let t: TestApp;
  let owner: TestUser;
  let mock: MockShopify;
  let overrides: ProviderOverrides;
  let worker: INestApplicationContext | undefined;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    ({ mock, overrides } = await startShopifyMock(SHOP, { legacyTokens: [LEGACY_TOKEN] }));
    const config = testConfig({ OUTBOUND_ADDRESSES: OUTBOUND.join(',') });
    t = await createTestApp([...overrides, [APP_CONFIG, config]]);
  });
  afterAll(async () => {
    await t.close();
    await mock.close();
  });
  beforeEach(async () => {
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    worker = await createTestWorker(overrides);
  });
  afterEach(async () => {
    await worker?.close();
    worker = undefined;
  });

  const overview = async (projectId: string) =>
    (await owner.agent.get(`${API}/projects/${projectId}/store`).set(org()).expect(200))
      .body as StoreOverviewDto;

  const waitForSync = (projectId: string, completedAfter = 0) =>
    waitFor(async () => {
      const current = await overview(projectId);
      const last = current.connection?.lastSync;
      if (last?.status === 'FAILED') {
        throw new Error(`Sync failed: ${last.errorMessage}`);
      }
      return last?.status === 'COMPLETED' && Date.parse(last.completedAt ?? '') > completedAfter
        ? current
        : undefined;
    });

  const connectWithToken = (projectId: string) =>
    owner.agent
      .post(`${API}/projects/${projectId}/store/token`)
      .set(org())
      .send({ shopDomain: SHOP, accessToken: LEGACY_TOKEN })
      .expect(201);

  const signedWebhook = (
    topic: string,
    body: object,
    webhookId: string,
    secret = mock.clientSecret,
  ) => {
    const raw = JSON.stringify(body);
    return owner.agent
      .post(`${API}/webhooks/shopify`)
      .set('content-type', 'application/json')
      .set('x-shopify-topic', topic)
      .set('x-shopify-shop-domain', SHOP)
      .set('x-shopify-webhook-id', webhookId)
      .set('x-shopify-hmac-sha256', createHmac('sha256', secret).update(raw).digest('base64'))
      .send(raw);
  };

  it('connects with a legacy token, syncs every entity and verifies the domain', async () => {
    const project = await createProject(owner, 'https://demo-store.com');
    const response = await owner.agent
      .post(`${API}/projects/${project.id}/store/token`)
      .set(org())
      .send({ shopDomain: 'store-test', accessToken: LEGACY_TOKEN })
      .expect(201);
    const connection = response.body as StoreConnectionDto;
    expect(connection).toMatchObject({
      mode: 'ACCESS_TOKEN',
      status: 'ACTIVE',
      shopDomain: SHOP,
      missingScopes: [],
    });
    expect(connection.shop).toMatchObject({
      name: 'Demo Store',
      primaryDomain: 'demo-store.com',
      currencyCode: 'USD',
    });
    expect(JSON.stringify(response.body)).not.toContain(LEGACY_TOKEN);

    const synced = await waitForSync(project.id);
    expect(synced.counts).toEqual({
      products: 14,
      variants: 21,
      media: 14,
      inventoryLevels: 40,
      locations: 3,
      collections: 3,
      blogs: 1,
      articles: 3,
      pages: 2,
    });
    expect(synced.snapshotAt).not.toBeNull();

    const drafts = (
      await owner.agent
        .get(`${API}/projects/${project.id}/store/products?status=DRAFT`)
        .set(org())
        .expect(200)
    ).body as Paginated<StoreProductDto>;
    expect(drafts.items.map((p) => p.handle)).toEqual(['demo-product-8']);
    const search = (
      await owner.agent
        .get(`${API}/projects/${project.id}/store/products?q=product 2&pageSize=5`)
        .set(org())
        .expect(200)
    ).body as Paginated<StoreProductDto>;
    expect(search.items[0]).toMatchObject({
      handle: 'demo-product-2',
      variantCount: 2,
      mediaCount: 1,
    });
    const locations = (
      await owner.agent.get(`${API}/projects/${project.id}/store/locations`).set(org()).expect(200)
    ).body as StoreLocationDto[];
    expect(locations.map((l) => [l.name, l.inventoryLevelCount])).toEqual([
      ['Partner fulfilment centre', 2],
      ['Store 1', 19],
      ['Warehouse', 19],
    ]);
    const collections = await owner.agent
      .get(`${API}/projects/${project.id}/store/collections`)
      .set(org())
      .expect(200);
    expect(
      collections.body.items.find((c: { handle: string }) => c.handle === 'on-sale'),
    ).toMatchObject({
      collectionType: 'SMART',
      productCount: 4,
    });

    // P3-09: the shop's primary domain matches the project → verified without DNS.
    const projectAfter = await owner.agent
      .get(`${API}/projects/${project.id}`)
      .set(org())
      .expect(200);
    expect(projectAfter.body.verificationStatus).toBe('VERIFIED');

    // A full re-sync with an item removed in the store prunes it.
    const removed = mock.catalog.pages.pop();
    await owner.agent.post(`${API}/projects/${project.id}/store/sync`).set(org()).expect(202);
    const resynced = await waitForSync(project.id, Date.parse(synced.snapshotAt ?? ''));
    expect(resynced.counts.pages).toBe(1);
    if (removed) {
      mock.catalog.pages.push(removed);
    }
  });

  it('connects with client credentials, subscribes webhooks and applies deliveries', async () => {
    const project = await createProject(owner, 'https://other-store.com');
    const response = await owner.agent
      .post(`${API}/projects/${project.id}/store/client-credentials`)
      .set(org())
      .send({ shopDomain: SHOP, clientId: mock.clientId, clientSecret: mock.clientSecret })
      .expect(201);
    expect(response.body).toMatchObject({ mode: 'CLIENT_CREDENTIALS', usesProjectApp: true });
    expect(JSON.stringify(response.body)).not.toContain(mock.clientSecret);
    expect(mock.webhookSubscriptions.map((s) => s.topic)).toContain('APP_UNINSTALLED');
    await waitForSync(project.id);

    await signedWebhook('products/delete', { id: 3 }, 'delivery-1', 'wrong-secret').expect(401);
    await signedWebhook('products/delete', { id: 3 }, 'delivery-1').expect(200);
    await signedWebhook('products/delete', { id: 3 }, 'delivery-1').expect(200); // duplicate: ignored
    expect((await overview(project.id)).counts.products).toBe(13);

    await signedWebhook('products/update', { id: 1 }, 'delivery-2').expect(200);
    const delayed = await t.app.get(QueueService).get(QUEUES.shopifySync).getDelayed();
    const jobs = delayed.filter((j) => j.id?.startsWith(`store-sync__webhook__${project.id}__`));
    expect(jobs.map((j) => j.data)).toEqual([{ projectId: project.id, incremental: true }]);
    await Promise.all(jobs.map((j) => j.remove()));

    await signedWebhook('customers/redact', { shop_domain: SHOP }, 'delivery-3').expect(200);
    await signedWebhook('app/uninstalled', { id: 1 }, 'delivery-4').expect(200);
    const after = await overview(project.id);
    expect(after.connection).toMatchObject({ status: 'DISCONNECTED' });
    expect(after.connection?.statusMessage).toContain('uninstalled');
  });

  it('handles a failed delivery when Shopify sends it again, under the same id', async () => {
    const project = await createProject(owner, 'https://retry-store.com');
    await owner.agent
      .post(`${API}/projects/${project.id}/store/client-credentials`)
      .set(org())
      .send({ shopDomain: SHOP, clientId: mock.clientId, clientSecret: mock.clientSecret })
      .expect(201);
    await waitForSync(project.id);

    const redact = () => signedWebhook('shop/redact', { shop_domain: SHOP }, 'delivery-redact');
    const down = vi
      .spyOn(t.prisma, '$transaction')
      .mockRejectedValueOnce(new Error('database unavailable'));
    await redact().expect(500);
    down.mockRestore();
    expect((await overview(project.id)).connection).not.toBeNull();

    await redact().expect(200);
    const erased = await overview(project.id);
    expect(erased.connection).toBeNull();
    expect(erased.counts).toMatchObject({ products: 0, collections: 0, articles: 0 });
  });

  it('says which addresses to allow when the app’s IP allowlist leaves the platform out', async () => {
    const project = await createProject(owner, 'https://allowlist-store.com');
    const connect = () =>
      owner.agent
        .post(`${API}/projects/${project.id}/store/client-credentials`)
        .set(org())
        .send({ shopDomain: SHOP, clientId: mock.clientId, clientSecret: mock.clientSecret });
    expect((await overview(project.id)).outboundAddresses).toEqual(OUTBOUND);
    mock.enforceAllowlist(true);
    try {
      const refused = await connect().expect(502);
      expect((refused.body as ApiErrorBody).message).toContain(
        `IP allowlist leaves this platform out, or it lacks an access scope. Allow ${OUTBOUND.join(', ')}`,
      );
    } finally {
      mock.enforceAllowlist(false);
    }
    await connect().expect(201);
    await waitForSync(project.id);
  });

  it('completes OAuth with expiring tokens and refreshes them when they expire', async () => {
    const project = await createProject(owner, 'https://oauth-store.com');
    const start = (
      await owner.agent
        .post(`${API}/projects/${project.id}/store/oauth`)
        .set(org())
        .send({ shopDomain: SHOP, clientId: mock.clientId, clientSecret: mock.clientSecret })
        .expect(200)
    ).body as OAuthStartDto;
    const authorize = new URL(start.authorizeUrl);
    expect(authorize.pathname).toBe('/admin/oauth/authorize');
    expect(authorize.searchParams.get('scope')).toContain('read_products');
    const state = authorize.searchParams.get('state') ?? '';

    const callback = (params: Record<string, string>) => {
      const message = Object.entries(params)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => `${k}=${v}`)
        .join('&');
      const hmac = createHmac('sha256', mock.clientSecret).update(message).digest('hex');
      return owner.agent.get(`${API}/integrations/shopify/callback`).query({ ...params, hmac });
    };
    const forged = await callback({
      code: 'x',
      shop: SHOP,
      state: 'not-a-state',
      timestamp: '1',
    }).expect(302);
    expect(forged.headers.location).toContain('error=');

    const ok = await callback({
      code: mock.issueAuthorizationCode(),
      shop: SHOP,
      state,
      timestamp: '1764500000',
    }).expect(302);
    expect(ok.headers.location).toBe(
      `http://localhost:3000/projects/${project.id}/store?connected=1`,
    );
    const first = await waitForSync(project.id);
    expect(first.connection).toMatchObject({ mode: 'OAUTH', status: 'ACTIVE' });
    expect(first.connection?.tokenExpiresAt).not.toBeNull();
    // The state is single-use.
    await callback({
      code: mock.issueAuthorizationCode(),
      shop: SHOP,
      state,
      timestamp: '1764500001',
    }).expect(302);

    mock.expireAccessTokens();
    const stored = await t.prisma.projectIntegration.findUniqueOrThrow({
      where: { projectId: project.id },
    });
    await t.prisma.projectIntegration.update({
      where: { id: stored.id },
      data: { accessTokenExpiresAt: new Date(Date.now() - 1000) },
    });
    await owner.agent.post(`${API}/projects/${project.id}/store/sync`).set(org()).expect(202);
    await waitForSync(project.id, Date.parse(first.snapshotAt ?? ''));
    const refreshed = await t.prisma.projectIntegration.findUniqueOrThrow({
      where: { projectId: project.id },
    });
    expect(refreshed.refreshTokenEncrypted).not.toBe(stored.refreshTokenEncrypted);
    expect(refreshed.accessTokenEncrypted).not.toContain('shpat_');
  });

  it('syncs the store as an audit stage and records the snapshot time', async () => {
    const site = await startFixtureSite('audit-store.com');
    await worker?.close();
    // One network override for both the storefront fixture and the mock Shopify Admin API.
    worker = await createTestWorker([
      [
        CRAWLER_NETWORK_OPTIONS,
        {
          connectOverrides: {
            [SHOP]: { host: '127.0.0.1', port: mock.port },
            'audit-store.com': { host: '127.0.0.1', port: site.store.port },
          },
        },
      ],
    ]);
    try {
      const project = await createProject(owner, site.websiteUrl);
      await owner.agent
        .post(`${API}/projects/${project.id}/store/token`)
        .set(org())
        .send({ shopDomain: SHOP, accessToken: LEGACY_TOKEN })
        .expect(201);
      await waitForSync(project.id);
      const started = await owner.agent
        .post(`${API}/projects/${project.id}/test-runs`)
        .set(org())
        .send({ modules: ['SEO'], configuration: { includeExternalLinks: false } })
        .expect(202);
      const run = await waitFor(
        async () => {
          const body = (await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()))
            .body as TestRunDetailDto;
          return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(body.status) ? body : undefined;
        },
        { timeoutMs: 30_000 },
      );
      expect(run.jobs.find((job) => job.jobType === 'shopify-sync')).toMatchObject({
        status: 'COMPLETED',
      });
      const stored = await t.prisma.testRun.findUniqueOrThrow({
        where: { id: run.id },
        select: { summary: true },
      });
      expect(stored.summary).toMatchObject({ storeSnapshotAt: expect.any(String) });
    } finally {
      await site.store.close();
    }
  });

  it('runs overlapping syncs of one project one at a time without losing data', async () => {
    const project = await createProject(owner, 'https://overlap-store.com');
    await owner.agent
      .post(`${API}/projects/${project.id}/store/token`)
      .set(org())
      .send({ shopDomain: SHOP, accessToken: LEGACY_TOKEN })
      .expect(201);
    const first = await waitForSync(project.id);
    // Two full syncs queued at the same moment (e.g. "Sync now" racing an audit stage).
    const queue = t.app.get(QueueService).get(QUEUES.shopifySync);
    const runs = await Promise.all(
      [0, 1].map(() =>
        t.prisma.syncRun.create({
          data: { organizationId: owner.orgId, projectId: project.id, trigger: 'MANUAL' },
        }),
      ),
    );
    await Promise.all(
      runs.map((run) =>
        queue.add('store-sync', { projectId: project.id, syncRunId: run.id, incremental: false }),
      ),
    );
    await waitFor(
      async () => {
        const rows = await t.prisma.syncRun.findMany({
          where: { id: { in: runs.map((run) => run.id) } },
        });
        return rows.every((row) => row.status === 'COMPLETED') ? rows : undefined;
      },
      { timeoutMs: 30_000 },
    );
    const rows = await t.prisma.syncRun.findMany({
      where: { id: { in: runs.map((run) => run.id) } },
      orderBy: { startedAt: 'asc' },
    });
    // Serialized: the second started only after the first completed.
    expect(
      (rows[1]?.startedAt?.getTime() ?? 0) >= (rows[0]?.completedAt?.getTime() ?? Infinity),
    ).toBe(true);
    expect((await overview(project.id)).counts).toEqual(first.counts);
  });

  it('steps aside while the store is being read, and takes over from a worker that died', async () => {
    const project = await createProject(owner, 'https://busy-store.com');
    await connectWithToken(project.id);
    await waitForSync(project.id);
    const handler = worker?.get(StoreSyncHandler) ?? expect.fail('no worker');
    const queue = t.app.get(QueueService).get(QUEUES.shopifySync);
    const { orgId: organizationId } = owner;
    const projectId = project.id;
    const job = (data: object, name = STORE_SYNC_JOB) =>
      ({ name, data, moveToDelayed: vi.fn(), attemptsMade: 0, opts: {} }) as unknown as Job;
    const asked = await t.prisma.syncRun.create({
      data: { organizationId, projectId, trigger: 'MANUAL' },
    });
    const audit = await t.prisma.testRun.create({
      data: {
        organizationId,
        projectId,
        modules: ['SEO'],
        configuration: {},
        status: 'DISCOVERING',
        jobs: { create: { jobType: SHOPIFY_SYNC_JOB_TYPE, queueName: QUEUES.shopifySync } },
      },
    });
    const readings = await t.prisma.syncRun.count();

    await withLock(t.redis.client, `qa:store-sync:${projectId}`, async () => {
      // What changes meanwhile is gathered for the next reading, without keeping a worker busy.
      await handler.handle(job({ projectId, incremental: true }));
      expect((await queue.getDelayed()).map(({ data }) => data)).toEqual([
        { projectId, incremental: true },
      ]);
      const stage = { testRunId: audit.id, jobType: SHOPIFY_SYNC_JOB_TYPE };
      for (const each of [
        job({ projectId, syncRunId: asked.id, incremental: false }),
        job(stage, SHOPIFY_SYNC_JOB_TYPE),
      ]) {
        await expect(handler.handle(each, 'token')).rejects.toBeInstanceOf(DelayedError);
        expect(each.moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'token');
      }
    });
    expect(await t.prisma.syncRun.count()).toBe(readings);
    expect(await t.prisma.testJob.findFirstOrThrow()).toMatchObject({
      status: 'PENDING',
      attempts: 0,
      startedAt: null,
    });

    const lost = await t.prisma.syncRun.create({
      data: { organizationId, projectId, trigger: 'WEBHOOK', status: 'RUNNING' },
    });
    await handler.handle(job({ projectId, syncRunId: asked.id, incremental: false }));
    const statusOf = async ({ id }: { id: string }) =>
      (await t.prisma.syncRun.findUniqueOrThrow({ where: { id } })).status;
    expect(await statusOf(asked)).toBe('COMPLETED');
    expect(await statusOf(lost)).toBe('FAILED');
  });

  it('reads the store again when asked, however long ago a reading got lost', async () => {
    const project = await createProject(owner, 'https://lost-store.com');
    await connectWithToken(project.id);
    await waitForSync(project.id);
    await worker?.close();
    worker = undefined;
    const lost = await t.prisma.syncRun.create({
      data: {
        organizationId: owner.orgId,
        projectId: project.id,
        trigger: 'MANUAL',
        status: 'RUNNING',
        createdAt: new Date(Date.now() - 3 * 60 * 60_000),
      },
    });
    const ask = async () =>
      (await owner.agent.post(`${API}/projects/${project.id}/store/sync`).set(org()).expect(202))
        .body.id as string;
    const asked = await ask();
    expect(asked).not.toBe(lost.id);
    // One that is on its way is enough.
    expect(await ask()).toBe(asked);
  });

  it('limits connecting to admins, hides other tenants and purges data on disconnect', async () => {
    const project = await createProject(owner, 'https://rbac-store.com');
    const member = await registerUser(t.http, 'Member');
    await owner.agent
      .post(`${API}/organizations/${owner.orgId}/members`)
      .send({ email: member.email, role: 'MEMBER' })
      .expect(201);
    await member.agent
      .post(`${API}/projects/${project.id}/store/token`)
      .set(org())
      .send({ shopDomain: SHOP, accessToken: LEGACY_TOKEN })
      .expect(403);
    await member.agent.get(`${API}/projects/${project.id}/store`).set(org()).expect(200);

    await owner.agent
      .post(`${API}/projects/${project.id}/store/token`)
      .set(org())
      .send({ shopDomain: SHOP, accessToken: LEGACY_TOKEN })
      .expect(201);
    await waitForSync(project.id);

    const outsider = await registerUser(t.http, 'Outsider');
    const theirs = { 'x-organization-id': outsider.orgId };
    await outsider.agent.get(`${API}/projects/${project.id}/store`).set(theirs).expect(404);
    await outsider.agent
      .get(`${API}/projects/${project.id}/store/products`)
      .set(theirs)
      .expect(404);
    await outsider.agent.delete(`${API}/projects/${project.id}/store`).set(theirs).expect(404);

    await owner.agent
      .post(`${API}/projects/${project.id}/store/token`)
      .set(org())
      .send({ shopDomain: 'evil.com', accessToken: LEGACY_TOKEN })
      .expect(400);
    await owner.agent.delete(`${API}/projects/${project.id}/store`).set(org()).expect(204);
    const after = await overview(project.id);
    expect(after.connection).toBeNull();
    expect(after.counts.products).toBe(0);
  });
});
