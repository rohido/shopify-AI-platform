import type { INestApplicationContext } from '@nestjs/common';
import { type FixtureShop, startFixtureShop } from '@qa/browser/testing';
import type { ModuleResultsDto, TestRunDetailDto, UiCaptureDto } from '@qa/core';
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

const SITE = 'ui-store.com';

describe('UI Basic audit (Phase 5)', () => {
  let t: TestApp;
  let shop: FixtureShop;
  let worker: INestApplicationContext;
  let owner: TestUser;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: SITE });
    t = await createTestApp();
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    worker = await createTestWorker([
      [
        CRAWLER_NETWORK_OPTIONS,
        { connectOverrides: { [SITE]: { host: '127.0.0.1', port: shop.port } } },
      ],
    ]);
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await shop?.close();
  });

  it('renders sampled templates at three viewports and reports the seeded layout defects only', async () => {
    const project = await createProject(owner, `http://${SITE}`);
    const started = await owner.agent
      .post(`${API}/projects/${project.id}/test-runs`)
      .set(org())
      .send({
        modules: ['UI'],
        configuration: { samplesPerPageType: 4, includeExternalLinks: false },
      })
      .expect(202);
    const run = await waitFor(
      async () => {
        const body = (await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()))
          .body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(body.status) ? body : undefined;
      },
      { timeoutMs: 120_000 },
    );
    expect(run.status).toBe('COMPLETED');

    const captures = (
      await owner.agent.get(`${API}/test-runs/${run.id}/ui-captures`).set(org()).expect(200)
    ).body as UiCaptureDto[];
    const pages = [...new Set(captures.map((capture) => new URL(capture.pageUrl).pathname))].sort();
    expect(pages).toEqual(
      expect.arrayContaining([
        '/',
        '/cart',
        '/search',
        '/products/broken-layout',
        '/products/linen-shirt',
      ]),
    );
    expect(new Set(captures.map((capture) => capture.viewport))).toEqual(
      new Set(['desktop', 'tablet', 'mobile']),
    );
    expect(captures.every((capture) => capture.hasScreenshot && capture.error === null)).toBe(true);
    // Sizes are CSS px (boxes share that space), even for 2× mobile screenshots.
    expect(captures.every((capture) => capture.imageWidth === capture.width)).toBe(true);

    const issues = await t.prisma.issue.findMany({
      where: { projectId: project.id, module: 'UI' },
      select: { ruleId: true, entityKey: true },
    });
    const found = (ruleId: string) =>
      issues
        .filter((issue) => issue.ruleId === ruleId)
        .map((issue) => issue.entityKey.replace(`http://${SITE}`, ''));
    expect(found('ui.layout.horizontal_scroll')).toEqual(['/products/broken-layout @mobile']);
    expect(found('ui.layout.obscured_controls')).toEqual(
      expect.arrayContaining([
        '/products/broken-layout @desktop',
        '/products/broken-layout @mobile',
      ]),
    );
    expect(found('ui.mobile.tap_targets')).toEqual(['/products/broken-layout @mobile']);
    expect(found('ui.mobile.small_text')).toEqual(['/products/broken-layout @mobile']);
    for (const rule of [
      'ui.text.clipped',
      'ui.image.broken',
      'ui.image.distorted',
      'ui.image.missing_dimensions',
      'ui.image.overflows_container',
    ]) {
      expect(found(rule).every((key) => key.startsWith('/products/broken-layout @'))).toBe(true);
      expect(found(rule).length).toBeGreaterThan(0);
    }
    // Clean templates (home, cart, search, other products) raise nothing.
    expect(issues.filter((issue) => !issue.entityKey.includes('/products/broken-layout'))).toEqual(
      [],
    );

    const results = (
      await owner.agent.get(`${API}/test-runs/${run.id}/results/UI`).set(org()).expect(200)
    ).body as ModuleResultsDto;
    expect(results.card.state).toBe('SCORED');
    expect(results.facts[0]).toMatchObject({
      kind: 'UI',
      viewports: ['desktop', 'tablet', 'mobile'],
      failedCaptures: 0,
    });

    // Screenshots are tenant-scoped WebP files; the org can come as a query parameter for <img>.
    const capture = captures.find(
      (item) => item.pageUrl.endsWith('/products/broken-layout') && item.viewport === 'mobile',
    );
    const image = await owner.agent
      .get(
        `${API}/test-runs/${run.id}/ui-captures/${capture?.id}/image/full?organizationId=${owner.orgId}`,
      )
      .buffer(true)
      .expect(200);
    expect(image.headers['content-type']).toBe('image/webp');
    const stranger = await registerUser(t.http, 'Stranger');
    await stranger.agent
      .get(`${API}/test-runs/${run.id}/ui-captures/${capture?.id}/image/full`)
      .set({ 'x-organization-id': stranger.orgId })
      .expect(404);
  });
});
