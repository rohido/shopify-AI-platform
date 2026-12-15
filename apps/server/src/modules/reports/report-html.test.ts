import { describe, expect, it } from 'vitest';
import { esc, renderReportHtml } from './report-html.js';
import type { ReportModel } from './report-model.service.js';

const evil = '<img src=x onerror="alert(1)">';
const counts = { CRITICAL: 1, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };

function model(overrides: Partial<ReportModel> = {}): ReportModel {
  return {
    scope: 'EXECUTIVE',
    generatedAt: '2026-11-30T12:00:00.000Z',
    project: { name: `Shop ${evil}`, websiteUrl: 'https://demo-store.com', platform: 'SHOPIFY' },
    run: {
      id: 'run-1',
      createdAt: '2026-11-30T10:00:00.000Z',
      completedAt: null,
      status: 'COMPLETED',
      storeSnapshotAt: null,
    },
    overall: 72,
    bySeverity: counts,
    modules: [
      {
        module: 'SEO',
        selected: true,
        score: 72,
        totalChecks: 10,
        failedChecks: 2,
        bySeverity: counts,
        topFindings: [
          {
            ruleId: 'seo.title.missing',
            title: `Missing title ${evil}`,
            module: 'SEO',
            severity: 'CRITICAL',
            findingType: 'DEFECT',
            advisory: false,
            detail: null,
            pageUrl: `https://demo-store.com/products/${evil}`,
            recommendation: 'Add a title.',
          },
        ],
      },
      {
        module: 'UX',
        selected: false,
        score: null,
        totalChecks: 0,
        failedChecks: 0,
        bySeverity: counts,
        topFindings: [],
      },
    ],
    critical: [],
    recommendations: [],
    comparison: {
      previousDate: '2026-11-20T10:00:00.000Z',
      previousOverall: 65,
      new: 2,
      fixed: 5,
      reopened: 1,
    },
    detail: null,
    ...overrides,
  };
}

describe('report HTML', () => {
  it('escapes every store-controlled value and carries no scripts', () => {
    const html = renderReportHtml(model());
    expect(html).not.toContain(evil);
    expect(html).toContain(esc(evil));
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('Since the previous audit');
    expect(html).toContain('Fixed issues');
    // Modules that weren't part of the audit are left out.
    expect(html).not.toContain('<h3>UX');
  });

  it('renders module reports with issue groups and checks', () => {
    const html = renderReportHtml(
      model({
        scope: 'SEO',
        detail: {
          module: 'SEO',
          checks: [
            {
              title: 'Missing title',
              area: 'title',
              status: 'FAILING',
              advisory: false,
              applicable: 200,
              failed: 3,
            },
            {
              title: 'Spelling or grammar mistakes',
              area: 'ai',
              status: 'PASSING',
              advisory: true,
              applicable: 40,
              failed: 0,
            },
          ],
          groups: [
            {
              ruleId: 'seo.title.missing',
              title: 'Missing title',
              severity: 'HIGH',
              findingType: 'DEFECT',
              advisory: false,
              description: 'Pages need titles.',
              recommendation: 'Add a title.',
              count: 30,
              entities: [{ label: 'https://demo-store.com/a', detail: null }],
            },
          ],
          facts: [],
        },
      }),
    );
    expect(html).toContain('SEO report');
    expect(html).toContain('… and 29 more');
    expect(html).toContain('<td class="num">200</td>');
    // An AI check neither passes nor fails.
    expect(html).toMatch(/Spelling or grammar mistakes<\/td><td>ai<\/td><td>AI advice<\/td>/);
  });

  it('labels AI advice wherever it is listed next to what the checks found', () => {
    const finding = {
      ruleId: 'content.ai.product_placeholder',
      title: 'Unfinished text in a product description',
      module: 'CONTENT' as const,
      severity: 'HIGH' as const,
      findingType: 'WARNING' as const,
      advisory: true,
      detail: null,
      pageUrl: null,
      recommendation: 'Replace it.',
    };
    const html = renderReportHtml(
      model({ critical: [finding], recommendations: [{ ...finding, affected: 2 }] }),
    );
    expect(html.match(/class="badge advice">AI advice</g)).toHaveLength(2);
    expect(renderReportHtml(model())).not.toContain('AI advice');
  });
});
