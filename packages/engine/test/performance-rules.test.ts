import type { FieldMetrics, LabMetrics, PerformancePage, PerformanceSource } from '@qa/core';
import { describe, expect, it } from 'vitest';
import {
  bestOfRuns,
  needsAnotherRun,
  PERFORMANCE_RULES,
  performanceSample,
  type Rule,
  runRules,
} from '../src/index.js';
import * as P from '../src/performance/rules.js';
import type { PerformanceAuditInput } from '../src/performance/types.js';
import { ORIGIN } from './builders.js';

function lab(overrides: Partial<LabMetrics> = {}): LabMetrics {
  return {
    score: 92,
    lcpMs: 2100,
    cls: 0.03,
    tbtMs: 120,
    fcpMs: 1200,
    speedIndexMs: 2400,
    ttfbMs: 300,
    lighthouseVersion: '13.6.0',
    ...overrides,
  };
}

function field(overrides: Partial<FieldMetrics> = {}): FieldMetrics {
  return {
    lcpMs: 2000,
    inpMs: 150,
    cls: 0.05,
    fcpMs: 1500,
    ttfbMs: 600,
    period: '2026-11-01 – 2026-11-28',
    ...overrides,
  };
}

function page(path: string, overrides: Partial<PerformancePage> = {}): PerformancePage {
  return {
    url: new URL(path, ORIGIN).href,
    pageType: 'PRODUCT',
    lab: lab(),
    runs: 1,
    field: null,
    opportunities: [],
    error: null,
    ...overrides,
  };
}

const input = (
  pages: PerformancePage[],
  originField: FieldMetrics | null = null,
  source: PerformanceSource = 'PAGESPEED',
): PerformanceAuditInput => ({
  origin: ORIGIN,
  strategy: 'MOBILE',
  source,
  pages,
  originField,
});

const run = (rule: Rule<PerformanceAuditInput>, data: PerformanceAuditInput) => {
  const result = runRules([rule], data);
  return {
    execution: result.executions[0],
    findings: result.findings.map((item) => ({ ...item.finding, severity: item.severity })),
  };
};

describe('performance rules (P7-04)', () => {
  it('pass a fast page and skip pages that could not be measured', () => {
    const result = runRules(
      PERFORMANCE_RULES,
      input([page('/'), page('/products/x', { lab: null, error: 'FAILED_DOCUMENT_REQUEST' })]),
    );
    expect(PERFORMANCE_RULES).toHaveLength(7);
    expect(result.findings).toEqual([]);
    expect(
      result.executions.find((execution) => execution.rule.id === 'seo.performance.lcp')
        ?.applicable,
    ).toBe(1);
  });

  it('prefer real-user data over the lab run and grade by Google thresholds', () => {
    const fieldSlow = page('/a', { lab: lab({ lcpMs: 1800 }), field: field({ lcpMs: 4600 }) });
    const labOnly = page('/b', { lab: lab({ lcpMs: 3100 }) });
    const fieldFast = page('/c', { lab: lab({ lcpMs: 5200 }), field: field({ lcpMs: 2300 }) });
    const findings = run(P.largestContentfulPaint, input([fieldSlow, labOnly, fieldFast])).findings;
    expect(
      findings.map((finding) => [
        finding.entityKey.replace(ORIGIN, ''),
        finding.severity,
        finding.detail,
      ]),
    ).toEqual([
      ['/a', 'HIGH', 'LCP 4.6 s (poor; good ≤ 2.5 s)'],
      ['/b', 'MEDIUM', 'LCP 3.1 s (needs improvement; good ≤ 2.5 s)'],
    ]);
    expect(findings[0]?.evidence[1]).toMatchObject({
      rows: [
        ['4.6 s', '≤ 2.5 s', '> 4.0 s', 'real users, 75th percentile (2026-11-01 – 2026-11-28)'],
      ],
    });
    expect(findings[1]?.evidence[1]).toMatchObject({
      rows: [['3.1 s', '≤ 2.5 s', '> 4.0 s', 'lab run, simulated mobile']],
    });
  });

  it('say when a lab value comes from our own worker and weigh it lower (P7-06)', () => {
    const slow = page('/b', { lab: lab({ lcpMs: 3100 }) });
    const local = run(P.largestContentfulPaint, input([slow], null, 'LOCAL')).findings;
    expect(local).toMatchObject([
      { confidence: 0.8, detail: 'LCP 3.1 s (needs improvement; good ≤ 2.5 s)' },
    ]);
    expect(local[0]?.evidence[1]).toMatchObject({
      rows: [
        ['3.1 s', '≤ 2.5 s', '> 4.0 s', 'lab run on our worker (Lighthouse), simulated mobile'],
      ],
    });
    // Google's lab run and real users keep full confidence.
    expect(run(P.largestContentfulPaint, input([slow])).findings[0]?.confidence).toBe(1);
    const real = page('/a', { field: field({ lcpMs: 4600 }) });
    expect(
      run(P.largestContentfulPaint, input([real], null, 'LOCAL')).findings[0]?.confidence,
    ).toBe(1);
  });

  it('judge a value as it is shown', () => {
    const lcpOf = (lcpMs: number) =>
      run(P.largestContentfulPaint, input([page('/', { lab: lab({ lcpMs }) })])).findings.map(
        (finding) => [finding.detail, finding.severity],
      );
    // “LCP 2.5 s, good ≤ 2.5 s” is no finding.
    expect(lcpOf(2540)).toEqual([]);
    expect(lcpOf(2560)).toEqual([['LCP 2.6 s (needs improvement; good ≤ 2.5 s)', 'MEDIUM']]);
    expect(lcpOf(4040)).toEqual([['LCP 4.0 s (needs improvement; good ≤ 2.5 s)', 'MEDIUM']]);
    expect(lcpOf(4060)).toEqual([['LCP 4.1 s (poor; good ≤ 2.5 s)', 'HIGH']]);
    const origin = (cls: number) =>
      run(P.originCoreWebVitals, input([page('/')], field({ cls }))).findings;
    expect(origin(0.104)).toEqual([]);
    expect(origin(0.106)).toMatchObject([{ detail: 'CLS 0.11', severity: 'MEDIUM' }]);
  });

  it('say how many runs a lab value is the best of (S-019)', () => {
    const slow = page('/b', { lab: lab({ lcpMs: 3100 }), runs: 3 });
    const sourceOf = (source: PerformanceSource) =>
      run(P.largestContentfulPaint, input([slow], null, source)).findings[0]?.evidence[1];
    expect(sourceOf('LOCAL')).toMatchObject({
      rows: [
        [
          '3.1 s',
          '≤ 2.5 s',
          '> 4.0 s',
          'best of 3 lab runs on our worker (Lighthouse), simulated mobile',
        ],
      ],
    });
    expect(sourceOf('PAGESPEED')).toMatchObject({
      rows: [['3.1 s', '≤ 2.5 s', '> 4.0 s', 'best of 3 lab runs, simulated mobile']],
    });
  });

  it('judge INP on real users only and CLS, TBT and TTFB on either', () => {
    const slow = page('/slow', {
      lab: lab({ cls: 0.31, tbtMs: 750, ttfbMs: 900 }),
      field: field({ inpMs: 260, cls: null, ttfbMs: null }),
    });
    const ids = (rule: Rule<PerformanceAuditInput>) =>
      run(rule, input([slow])).findings.map((finding) => finding.detail);
    expect(ids(P.interactionToNextPaint)).toEqual([
      'INP 260 ms (needs improvement; good ≤ 200 ms)',
    ]);
    expect(ids(P.cumulativeLayoutShift)).toEqual(['CLS 0.31 (poor; good ≤ 0.10)']);
    expect(ids(P.totalBlockingTime)).toEqual(['TBT 750 ms (poor; good ≤ 200 ms)']);
    expect(ids(P.timeToFirstByte)).toEqual(['TTFB 900 ms (needs improvement; good ≤ 800 ms)']);
    expect(run(P.interactionToNextPaint, input([page('/lab-only')])).execution?.applicable).toBe(0);
  });

  it('list only the opportunities worth the effort, largest savings first', () => {
    const withOpportunities = page('/heavy', {
      opportunities: [
        {
          id: 'render-blocking-insight',
          title: 'Render blocking requests',
          displayValue: 'Est savings of 850 ms',
          savings: { FCP: 850, LCP: 0 },
          bytes: null,
        },
        {
          id: 'image-delivery-insight',
          title: 'Improve image delivery',
          displayValue: 'Est savings of 420 KiB',
          savings: { LCP: 120 },
          bytes: 430_000,
        },
        {
          id: 'unused-css-rules',
          title: 'Reduce unused CSS',
          displayValue: 'Est savings of 12 KiB',
          savings: { FCP: 10 },
          bytes: 12_000,
        },
      ],
    });
    const findings = run(
      P.performanceOpportunities,
      input([withOpportunities, page('/light')]),
    ).findings;
    expect(findings).toHaveLength(1);
    expect(findings[0]?.evidence[1]).toMatchObject({
      items: [
        'Render blocking requests · Est savings of 850 ms · ≈ 850 ms faster',
        'Improve image delivery · Est savings of 420 KiB · ≈ 120 ms faster',
      ],
    });
  });

  it('assess the whole origin on real-user Core Web Vitals', () => {
    const passing = run(P.originCoreWebVitals, input([page('/')], field()));
    expect(passing.findings).toEqual([]);
    const failing = run(
      P.originCoreWebVitals,
      input([page('/')], field({ lcpMs: 4300, inpMs: 240 })),
    );
    expect(failing.findings).toMatchObject([{ severity: 'HIGH', detail: 'LCP 4.3 s, INP 240 ms' }]);
    expect(run(P.originCoreWebVitals, input([page('/')])).execution?.applicable).toBe(0);
  });
});

describe('several lab runs of one page (S-019)', () => {
  it('ask for another run when the page wasn’t measured or a finding would rest on this one', () => {
    expect(needsAnotherRun(page('/fast'))).toBe(false);
    expect(needsAnotherRun(page('/', { lab: null, runs: 0, error: 'NO_FCP' }))).toBe(true);
    for (const slow of [{ lcpMs: 2560 }, { cls: 0.11 }, { tbtMs: 201 }, { ttfbMs: 801 }]) {
      expect(needsAnotherRun(page('/', { lab: lab(slow) }))).toBe(true);
    }
    // First paint and speed index are shown, not judged; a metric without a value says nothing.
    const shown = lab({ fcpMs: 6000, speedIndexMs: 9000, cls: null, ttfbMs: null });
    expect(needsAnotherRun(page('/', { lab: shown }))).toBe(false);
  });

  it('don’t ask again where real users have the say', () => {
    const slow = lab({ lcpMs: 5200, cls: 0.4, ttfbMs: 2000 });
    expect(needsAnotherRun(page('/', { lab: slow, field: field() }))).toBe(false);
    expect(needsAnotherRun(page('/', { lab: slow, field: field({ cls: null }) }))).toBe(true);
    // No user data stands in for blocking time.
    const blocked = page('/', { lab: lab({ tbtMs: 900 }), field: field() });
    expect(needsAnotherRun(blocked)).toBe(true);
  });

  it('count each metric’s best value and keep what the faster run found', () => {
    const finding = (id: string) => ({ id, title: id, displayValue: null, savings: {}, bytes: 1 });
    const first = page('/', {
      lab: lab({ score: 81, lcpMs: 4900, tbtMs: 30, cls: 0, ttfbMs: null }),
      opportunities: [finding('slow-run')],
    });
    const second = page('/', {
      lab: lab({ score: 97, lcpMs: 2300, tbtMs: 90, cls: 0.02, ttfbMs: 180 }),
      opportunities: [finding('fast-run')],
    });
    for (const both of [bestOfRuns(first, second), bestOfRuns(second, first)]) {
      expect(both).toMatchObject({
        runs: 2,
        lab: { score: 97, lcpMs: 2300, tbtMs: 30, cls: 0, ttfbMs: 180 },
        opportunities: [{ id: 'fast-run' }],
        error: null,
      });
      expect(needsAnotherRun(both)).toBe(false);
    }
  });

  it('let a run that worked stand for one that didn’t', () => {
    const failed = page('/', { lab: null, runs: 0, error: 'FAILED_DOCUMENT_REQUEST' });
    const worked = page('/');
    expect(bestOfRuns(failed, worked)).toEqual(worked);
    expect(bestOfRuns(worked, failed)).toEqual(worked);
    const again = page('/', { lab: null, runs: 0, error: 'Timed out' });
    expect(bestOfRuns(failed, again)).toMatchObject({ lab: null, runs: 0, error: 'Timed out' });
  });
});

describe('performance sampling (P7-04)', () => {
  it('takes the shallowest page of each measured template', () => {
    const crawled = [
      { url: `${ORIGIN}/products/deep`, pageType: 'PRODUCT' as const, depth: 3, title: null },
      { url: `${ORIGIN}/products/linen`, pageType: 'PRODUCT' as const, depth: 1, title: null },
      { url: `${ORIGIN}/`, pageType: 'HOME' as const, depth: 0, title: null },
      { url: `${ORIGIN}/cart`, pageType: 'CART' as const, depth: 1, title: null },
      { url: `${ORIGIN}/collections/all`, pageType: 'COLLECTION' as const, depth: 1, title: null },
    ];
    expect(performanceSample(crawled).map((page) => page.url.replace(ORIGIN, ''))).toEqual([
      '/',
      '/products/linen',
      '/collections/all',
    ]);
  });
});
