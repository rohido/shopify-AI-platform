import type { INestApplicationContext } from '@nestjs/common';
import { type FixtureShop, startFixtureShop } from '@qa/browser/testing';
import type { ModuleResultsDto, ProjectDto, TestRunDetailDto, UxResultDto } from '@qa/core';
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

const SITE = 'ux-store.com';

describe('UX Basic audit (Phase 5)', () => {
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
        { connectOverrides: { [SITE]: { host: shop.address, port: shop.port } } },
      ],
    ]);
  });
  afterAll(async () => {
    await worker?.close();
    await t?.close();
    await shop?.close();
  });

  async function audit(projectId: string): Promise<string> {
    const started = await owner.agent
      .post(`${API}/projects/${projectId}/test-runs`)
      .set(org())
      .send({ modules: ['UX'], configuration: { includeExternalLinks: false } })
      .expect(202);
    await waitFor(
      async () => {
        const body = (await owner.agent.get(`${API}/test-runs/${started.body.id}`).set(org()))
          .body as TestRunDetailDto;
        return ['COMPLETED', 'PARTIAL', 'FAILED'].includes(body.status) ? body : undefined;
      },
      { timeoutMs: 120_000 },
    );
    return started.body.id as string;
  }
  const results = async (runId: string) =>
    (await owner.agent.get(`${API}/test-runs/${runId}/ux-results`).set(org()).expect(200))
      .body as UxResultDto[];

  it('passes the shopping journey on a healthy store and fails broken outcomes', async () => {
    const project = await createProject(owner, `http://${SITE}`);
    // P9-09: with the merchant's signature, the crawl and the browser sign every request.
    const signature = 'sig1=:c2lnbmVk:';
    const expires = Math.floor(Date.now() / 1000) + 3600;
    await owner.agent
      .patch(`${API}/projects/${project.id}`)
      .set(org())
      .send({
        crawlerSignature: {
          signatureInput: `sig1=("@authority" "signature-agent");expires=${expires};keyid="k"`,
          signature,
        },
      })
      .expect(200);
    const requestsBefore = shop.signatures.length;
    const healthy = await audit(project.id);
    const sent = shop.signatures.slice(requestsBefore);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((request) => request.signature !== signature)).toEqual([]);
    const first = await results(healthy);
    expect(first.map((result) => [result.testId, result.status])).toEqual([
      ['page.console_errors', 'PASSED'],
      ['page.failed_requests', 'PASSED'],
      ['a11y.violations', 'PASSED'],
      ['nav.links_resolve', 'PASSED'],
      ['nav.mobile_menu', 'PASSED'],
      ['nav.mobile_reach', 'PASSED'],
      ['nav.mega_menu', 'PASSED'],
      ['nav.sticky_header', 'PASSED'],
      ['nav.breadcrumbs', 'PASSED'],
      ['search.results', 'PASSED'],
      ['collection.filter', 'PASSED'],
      ['collection.sort', 'PASSED'],
      ['collection.pagination', 'PASSED'],
      ['variant.matrix', 'PASSED'],
      ['variant.price', 'PASSED'],
      ['variant.availability', 'PASSED'],
      ['variant.url', 'PASSED'],
      ['variant.image', 'PASSED'],
      ['form.newsletter_required', 'PASSED'],
      ['form.newsletter_email', 'PASSED'],
      ['form.contact_required', 'PASSED'],
      ['form.contact_email', 'PASSED'],
      ['cart.add_to_cart', 'PASSED'],
      ['cart.drawer', 'PASSED'],
      ['cart.page_line', 'PASSED'],
      ['cart.persistence', 'PASSED'],
      ['cart.quantity', 'PASSED'],
      ['cart.subtotal', 'PASSED'],
      ['cart.free_shipping', 'PASSED'],
      ['cart.discount_invalid', 'PASSED'],
      ['checkout.reachable', 'PASSED'],
      ['cart.remove', 'PASSED'],
      ['cart.empty_state', 'PASSED'],
    ]);
    // The variant aspects share the matrix test's screenshot.
    expect(
      first
        .filter((result) => !/^variant\.(price|availability|url|image)$/.test(result.testId))
        .every((result) => result.hasScreenshot),
    ).toBe(true);
    // P9-01: the sampled product with variants was picked through, variant by variant.
    const matrix = first.find((result) => result.testId === 'variant.matrix')?.variantMatrix;
    expect(matrix?.rows.length).toBeGreaterThan(1);
    expect(
      matrix?.rows.every(
        (row) => !Object.values(row.checks).includes('FAIL') && row.admin === null,
      ),
    ).toBe(true);
    expect(matrix?.deepLinks.every((link) => link.preselected)).toBe(true);
    expect(first.find((result) => result.testId === 'variant.price')?.variantMatrix).toBeNull();
    expect(await t.prisma.issue.count({ where: { projectId: project.id, module: 'UX' } })).toBe(0);
    const card = (
      await owner.agent.get(`${API}/test-runs/${healthy}/results/UX`).set(org()).expect(200)
    ).body as ModuleResultsDto;
    expect(card.card.state).toBe('SCORED');
    // P9-07: nothing failed, so no journey kept its recording.
    expect(first.some((result) => result.hasVideo)).toBe(false);
    expect(card.facts[0]).toMatchObject({ kind: 'UX', tests: 33, passed: 33, failed: 0 });
    expect([...shop.carts.values()].every((items) => items.length === 0)).toBe(true);
    // P9-05: only form submissions the store refuses (no address) ever reached it.
    expect(shop.formPosts.length).toBeGreaterThan(0);
    expect(shop.formPosts.every((post) => !post.email.includes('@'))).toBe(true);
    const exported = await owner.agent
      .get(`${API}/test-runs/${healthy}/ux-results/export`)
      .set(org())
      .buffer(true)
      .expect(200);
    expect(String(exported.text).trimEnd().split('\r\n')).toHaveLength(34);

    shop.setFaults({ cart: true, mobileMenu: true });
    try {
      const broken = await audit(project.id);
      const second = await results(broken);
      const add = second.find((result) => result.testId === 'cart.add_to_cart');
      expect(add).toMatchObject({
        status: 'FAILED',
        expected: expect.stringContaining('/cart.js item count rises by 1'),
        actual: expect.stringContaining('item count 0 → 0'),
      });
      const issues = await t.prisma.issue.findMany({
        where: { projectId: project.id, module: 'UX' },
        select: { ruleId: true, severity: true, status: true },
        orderBy: { ruleId: 'asc' },
      });
      expect(issues).toEqual([
        { ruleId: 'ux.cart.add_to_cart', severity: 'CRITICAL', status: 'OPEN' },
        { ruleId: 'ux.nav.mobile_menu', severity: 'HIGH', status: 'OPEN' },
      ]);
      const image = await owner.agent
        .get(`${API}/test-runs/${broken}/ux-results/${add?.id}/image?organizationId=${owner.orgId}`)
        .buffer(true)
        .expect(200);
      expect(image.headers['content-type']).toBe('image/webp');
      // P9-07: the failed journey's recording, for its own organization only.
      expect(add?.hasVideo).toBe(true);
      const videoPath = `${API}/test-runs/${broken}/ux-results/${add?.id}/video`;
      const video = await owner.agent
        .get(`${videoPath}?organizationId=${owner.orgId}`)
        .buffer(true)
        .expect(200);
      expect(video.headers['content-type']).toBe('video/webm');
      expect(Number(video.headers['content-length'])).toBeGreaterThan(1000);
      const other = await registerUser(t.http, 'Other');
      await other.agent.get(`${videoPath}?organizationId=${other.orgId}`).expect(404);
      await other.agent.get(`${videoPath}?organizationId=${owner.orgId}`).expect(403);
    } finally {
      shop.setFaults({ cart: false, mobileMenu: false });
    }
    // Two full browser audits: ~45 s each on an idle machine, so the default timeout is too tight.
  }, 240_000);

  it('leaves a known defect alone when the store’s bot check stops the audit (P9-08)', async () => {
    const project = (
      await owner.agent
        .post(`${API}/projects`)
        .set(org())
        .send({ name: 'Staging', websiteUrl: `http://${SITE}`, environment: 'STAGING' })
        .expect(201)
    ).body as ProjectDto;
    const issues = () =>
      t.prisma.issue.findMany({
        where: { projectId: project.id, module: 'UX' },
        select: { ruleId: true, severity: true, status: true, occurrenceCount: true },
        orderBy: { ruleId: 'asc' },
      });
    const defect = {
      ruleId: 'ux.cart.add_to_cart',
      severity: 'CRITICAL',
      status: 'OPEN',
      occurrenceCount: 1,
    };
    shop.setFaults({ cart: true });
    try {
      await audit(project.id);
      expect(await issues()).toEqual([defect]);
      // The crawl gets through; the first page a browser opens meets the check, and it stays on.
      shop.challengeFrom('/apps/fixture-rewards/config.json', 10 * 60_000);
      const stopped = await audit(project.id);
      const judged = await results(stopped);
      expect(judged).toHaveLength(33);
      expect(judged.every((result) => result.status === 'ERRORED')).toBe(true);
      // Nothing is known about the cart, so its issue stays as it was; one finding says why.
      expect(await issues()).toEqual([
        {
          ruleId: 'ux.audit.blocked',
          severity: 'INFO',
          status: 'OPEN',
          occurrenceCount: 1,
        },
        defect,
      ]);
      const card = (
        await owner.agent.get(`${API}/test-runs/${stopped}/results/UX`).set(org()).expect(200)
      ).body as ModuleResultsDto;
      // Unjudged tests aren't passed checks: there is nothing to score.
      expect(card.card.summary?.score).toBeNull();
      // Two tries (one cool-down), not one per test.
      expect(shop.challengedRequests()).toBeLessThanOrEqual(8);
    } finally {
      shop.setFaults({ cart: false });
    }
  }, 240_000);
});
