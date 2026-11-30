import type { INestApplicationContext } from '@nestjs/common';
import type { RunComparisonDto } from '@qa/core';
import { defineRule, type Rule, runRules } from '@qa/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IssueRecorder } from '../src/modules/rule-engine/issue-recorder.service.js';
import { createTestApp, createTestWorker, resetState, type TestApp } from './helpers/test-app.js';
import { API, createProject, registerUser, type TestUser } from './helpers/users.js';

interface FakeCrawl {
  checked: string[];
  broken: string[];
}
const brokenPageRule: Rule<FakeCrawl> = defineRule<FakeCrawl>({
  id: 'seo.test.broken_page',
  module: 'SEO',
  category: 'SEO',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'PAGE',
  title: 'Broken page',
  description: 'A synthetic rule for history tests.',
  recommendation: 'Fix the page.',
  evaluate: (crawl) => ({
    applicable: crawl.checked.length,
    checked: crawl.checked,
    findings: crawl.broken.map((url) => ({
      entityKey: url,
      pageUrl: url,
      evidence: [{ kind: 'url' as const, label: 'Page', url }],
    })),
  }),
});

describe('audit history (P6-01, P6-04)', () => {
  let t: TestApp;
  let worker: INestApplicationContext;
  let owner: TestUser;
  let projectId: string;
  const org = () => ({ 'x-organization-id': owner.orgId });

  beforeAll(async () => {
    t = await createTestApp();
    worker = await createTestWorker();
    await resetState(t);
    owner = await registerUser(t.http, 'Owner');
    projectId = (await createProject(owner)).id;
  });
  afterAll(async () => {
    await worker.close();
    await t.close();
  });

  /** A finished audit whose SEO module saw `crawl`, with optional content facts. */
  async function audit(crawl: FakeCrawl, products?: number, available?: number): Promise<string> {
    const run = await t.prisma.testRun.create({
      data: {
        organizationId: owner.orgId,
        projectId,
        modules: ['SEO', 'CONTENT'],
        configuration: {},
        status: 'COMPLETED',
        completedAt: new Date(),
      },
    });
    await worker.get(IssueRecorder).record(
      {
        organizationId: owner.orgId,
        projectId,
        testRunId: run.id,
        module: 'SEO',
        ruleIds: [brokenPageRule.id],
        complete: false,
      },
      runRules([brokenPageRule], crawl),
    );
    if (products !== undefined) {
      await t.prisma.testJob.createMany({
        data: [
          {
            testRunId: run.id,
            jobType: 'product-audit',
            queueName: 'product-audit',
            module: 'CONTENT',
            status: 'COMPLETED',
            result: { facts: productFacts(products) },
          },
          {
            testRunId: run.id,
            jobType: 'inventory-audit',
            queueName: 'inventory-audit',
            module: 'CONTENT',
            status: 'COMPLETED',
            result: { facts: inventoryFacts(available ?? 0) },
          },
        ],
      });
    }
    return run.id;
  }

  const compare = async (runId: string, against?: string) =>
    (
      await owner.agent
        .get(`${API}/test-runs/${runId}/results/comparison${against ? `?against=${against}` : ''}`)
        .set(org())
        .expect(200)
    ).body as RunComparisonDto;

  it('counts new, fixed, reopened and unchanged issues between any two audits', async () => {
    const a = await audit({ checked: ['/a', '/b', '/c', '/d'], broken: ['/a', '/b', '/c'] });
    const b = await audit({ checked: ['/a', '/b', '/d'], broken: ['/a', '/d'] }, 10, 50);
    const c = await audit({ checked: ['/a', '/b', '/d'], broken: ['/b', '/d'] }, 12, 40);

    const bVsA = await compare(b);
    expect(bVsA.previous?.id).toBe(a);
    expect(bVsA.issues).toMatchObject({ new: 1, fixed: 1, reopened: 0, unchanged: 1 });
    expect(bVsA.newIssues.map((issue) => issue.pageUrl)).toEqual(['/d']);
    expect(bVsA.fixedIssues.map((issue) => issue.pageUrl)).toEqual(['/b']);

    const cVsB = await compare(c);
    expect(cVsB.issues).toMatchObject({ new: 0, fixed: 1, reopened: 1, unchanged: 1 });
    expect(cVsB.issues.bySeverity).toEqual({
      current: { CRITICAL: 0, HIGH: 2, MEDIUM: 0, LOW: 0, INFO: 0 },
      previous: { CRITICAL: 0, HIGH: 2, MEDIUM: 0, LOW: 0, INFO: 0 },
    });
    expect(cVsB.store).toMatchObject({
      products: { current: 12, previous: 10 },
      inventory: [{ location: 'Warehouse', current: 40, previous: 50 }],
    });
    const seo = cVsB.scores.find((score) => score.module === 'SEO');
    expect(seo?.delta).toBe((seo?.current ?? 0) - (seo?.previous ?? 0));

    // Across an audit in between: /b was fixed in B and came back in C → reopened, not new.
    const cVsA = await compare(c, a);
    expect(cVsA.issues).toMatchObject({ new: 1, fixed: 1, reopened: 1, unchanged: 0 });

    const stranger = await registerUser(t.http, 'Stranger');
    await stranger.agent
      .get(`${API}/test-runs/${c}/results/comparison`)
      .set({ 'x-organization-id': stranger.orgId })
      .expect(404);
  });

  it('exports audits, checks and pages as CSV', async () => {
    const csv = async (path: string) =>
      String((await owner.agent.get(`${API}${path}`).set(org()).buffer(true).expect(200)).text)
        .trimEnd()
        .split('\r\n');
    const audits = await csv(`/projects/${projectId}/test-runs/export`);
    expect(audits[0]).toBe(
      'audit_id,created_at,status,modules,overall_score,seo_score,security_score,content_score,ui_score,ux_score,started_at,completed_at,triggered_by',
    );
    expect(audits).toHaveLength(4);
    const runId = audits[1]?.split(',')[0];
    const checks = await csv(`/test-runs/${runId}/results/SEO/export`);
    expect(checks[1]).toContain('seo.test.broken_page');
    expect(await csv(`/projects/${projectId}/pages/export`)).toEqual([
      'url,final_url,page_type,http_status,depth,indexable,in_sitemap,title,response_time_ms,error,last_crawled_at',
    ]);
  });
});

function productFacts(totalProducts: number) {
  return {
    kind: 'CONTENT_PRODUCTS',
    totalProducts,
    byStatus: { ACTIVE: totalProducts, DRAFT: 0, ARCHIVED: 0, UNLISTED: 0 },
    liveProducts: totalProducts,
    publishedOnlineStore: totalProducts,
    withMultipleVariants: 0,
    totalVariants: totalProducts,
    missingImages: 0,
    missingDescriptions: 0,
    missingPrices: 0,
    zeroPriceProducts: 0,
    missingSkuProducts: 0,
    duplicateSkuProducts: 0,
    missingSeo: 0,
    incomplete: 0,
    tax: { taxableVariants: totalProducts, nonTaxableVariants: 0, mixedProducts: 0 },
  };
}

function inventoryFacts(available: number) {
  return {
    kind: 'CONTENT_INVENTORY',
    inventoryItems: 1,
    trackedVariants: 1,
    untrackedVariants: 0,
    zeroAvailableVariants: 0,
    negativeAvailableVariants: 0,
    positiveStockVariants: 1,
    productsWithDiscrepancies: 0,
    byLocation: [
      {
        externalId: 'gid://shopify/Location/1',
        name: 'Warehouse',
        isActive: true,
        fulfillsOnlineOrders: true,
        levels: 1,
        available,
        onHand: available,
        committed: 0,
        incoming: 0,
      },
    ],
  };
}
