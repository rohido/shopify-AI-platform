import type { EvidenceItem, FieldMetrics, PerformancePage, PerformanceSource } from '@qa/core';
import {
  CWV_THRESHOLDS,
  type CwvMetric,
  cwvRating,
  evidenceList,
  formatMetric,
  formatMs,
} from '@qa/core';
import type { Finding, Rule } from '../types.js';
import { defineRule } from '../types.js';
import type { PerformanceAuditInput } from './types.js';

/**
 * Page performance (P7-04): Core Web Vitals judged on real-user data (CrUX, 75th percentile) when
 * Chrome has it for the URL, otherwise on the lab run; plus Lighthouse's savings opportunities.
 * Thresholds are Google's published good / poor boundaries. Lab runs on our own worker (P7-06)
 * depend on its hardware, so their findings carry a lower confidence. A page that comes out slow has
 * been measured several times by then (`needsAnotherRun`, S-019).
 */

// Performance is part of SEO (Phase 7); the `performance` area comes from the rule ids.
const performance = { module: 'SEO', category: 'SEO' } as const;

const goodUpTo = (metric: CwvMetric) => `≤ ${formatMetric(metric, CWV_THRESHOLDS[metric].good)}`;
const poorOver = (metric: CwvMetric) => `> ${formatMetric(metric, CWV_THRESHOLDS[metric].poor)}`;

const measured = (input: PerformanceAuditInput): PerformancePage[] =>
  input.pages.filter((page) => page.error === null);

interface Reading {
  value: number;
  source: string;
  confidence: number;
}

/** CPU-bound lab metrics scale with the machine; ours isn't Google's reference hardware. */
const LOCAL_LAB_CONFIDENCE = 0.8;

/** Real-user value first (what Google ranks on), the lab value otherwise. */
function reading(
  page: PerformancePage,
  source: PerformanceSource,
  field: keyof Pick<FieldMetrics, 'lcpMs' | 'inpMs' | 'cls' | 'ttfbMs'> | null,
  lab: 'lcpMs' | 'cls' | 'tbtMs' | 'ttfbMs' | null,
): Reading | null {
  const real = field ? page.field?.[field] : null;
  if (real !== null && real !== undefined) {
    return {
      value: real,
      source: `real users, 75th percentile${page.field?.period ? ` (${page.field.period})` : ''}`,
      confidence: 1,
    };
  }
  const simulated = lab ? page.lab?.[lab] : null;
  if (simulated === null || simulated === undefined) {
    return null;
  }
  const runs = page.runs > 1 ? `best of ${page.runs} lab runs` : 'lab run';
  return source === 'LOCAL'
    ? {
        value: simulated,
        source: `${runs} on our worker (Lighthouse), simulated mobile`,
        confidence: LOCAL_LAB_CONFIDENCE,
      }
    : { value: simulated, source: `${runs}, simulated mobile`, confidence: 1 };
}

function metricRule(spec: {
  id: string;
  metric: CwvMetric;
  title: string;
  description: string;
  recommendation: string;
  read: (page: PerformancePage, source: PerformanceSource) => Reading | null;
}): Rule<PerformanceAuditInput> {
  return defineRule<PerformanceAuditInput>({
    ...performance,
    id: spec.id,
    severity: 'MEDIUM',
    findingType: 'WARNING',
    scope: 'PAGE',
    title: spec.title,
    description: spec.description,
    recommendation: spec.recommendation,
    evaluate(input) {
      const judged = measured(input).flatMap((page) => {
        const value = spec.read(page, input.source);
        return value ? [{ page, value }] : [];
      });
      const { metric } = spec;
      const name = metric.toUpperCase();
      return {
        applicable: judged.length,
        checked: judged.map(({ page }) => page.url),
        findings: judged.flatMap(({ page, value }): Finding[] => {
          const rating = cwvRating(metric, value.value);
          if (rating === 'GOOD') {
            return [];
          }
          const isPoor = rating === 'POOR';
          const shown = formatMetric(metric, value.value);
          return [
            {
              entityKey: page.url,
              pageUrl: page.url,
              severity: isPoor ? 'HIGH' : 'MEDIUM',
              findingType: isPoor ? 'DEFECT' : 'WARNING',
              confidence: value.confidence,
              detail: `${name} ${shown} (${isPoor ? 'poor' : 'needs improvement'}; good ${goodUpTo(metric)})`,
              evidence: [
                { kind: 'url', label: 'Page', url: page.url },
                {
                  kind: 'table',
                  label: name,
                  columns: ['Measured', 'Good', 'Poor', 'Source'],
                  rows: [[shown, goodUpTo(metric), poorOver(metric), value.source]],
                },
              ],
            },
          ];
        }),
      };
    },
  });
}

export const largestContentfulPaint = metricRule({
  id: 'seo.performance.lcp',
  metric: 'lcp',
  title: 'Largest Contentful Paint is slow',
  description:
    'LCP is when the main image or heading appears. Google uses it in rankings; above 2.5 s shoppers notice the wait.',
  recommendation:
    'Serve the hero/product image in a modern format at the displayed size, preload it, and remove render-blocking scripts and apps above the fold.',
  read: (page, source) => reading(page, source, 'lcpMs', 'lcpMs'),
});

export const interactionToNextPaint = metricRule({
  id: 'seo.performance.inp',
  metric: 'inp',
  title: 'Interaction to Next Paint is slow',
  description:
    'INP is how quickly the page responds to taps and clicks (real users only). Slow responses make filters, variant pickers and add-to-cart feel broken.',
  recommendation:
    'Cut main-thread JavaScript: remove unused apps, defer non-critical scripts and break up long tasks.',
  read: (page, source) => reading(page, source, 'inpMs', null),
});

export const cumulativeLayoutShift = metricRule({
  id: 'seo.performance.cls',
  metric: 'cls',
  title: 'Layout shifts while the page loads',
  description:
    'CLS measures content jumping around as the page loads — the classic mis-tap on “Add to cart”. Google uses it in rankings.',
  recommendation:
    'Give images, embeds and banners fixed dimensions or aspect ratios and avoid inserting content above existing content.',
  read: (page, source) => reading(page, source, 'cls', 'cls'),
});

export const totalBlockingTime = metricRule({
  id: 'seo.performance.tbt',
  metric: 'tbt',
  title: 'Main thread is blocked while loading (lab)',
  description:
    'Total Blocking Time is the lab stand-in for responsiveness: how long scripts block the page from reacting during load.',
  recommendation:
    'Audit third-party apps and theme scripts; defer or remove what isn’t needed for the first view.',
  read: (page, source) => reading(page, source, null, 'tbtMs'),
});

export const timeToFirstByte = metricRule({
  id: 'seo.performance.ttfb',
  metric: 'ttfb',
  title: 'Server responds slowly',
  description:
    'Time to First Byte is how long the first byte of the page takes. Everything else waits for it.',
  recommendation:
    'Reduce redirects before the page, and heavy Liquid loops or apps that render server-side; check the store’s location and market settings.',
  read: (page, source) => reading(page, source, 'ttfbMs', 'ttfbMs'),
});

const SAVINGS_MS = 300;
const SAVINGS_BYTES = 100 * 1024;

export const performanceOpportunities = defineRule<PerformanceAuditInput>({
  ...performance,
  id: 'seo.performance.opportunities',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'PAGE',
  title: 'Lighthouse found significant speed improvements',
  description:
    'Lighthouse estimates how much faster the page would load if specific problems were fixed (images, render-blocking resources, unused code, third parties).',
  recommendation: 'Start with the opportunities with the largest estimated savings.',
  evaluate(input) {
    const pages = measured(input).filter((page) => page.lab !== null);
    return {
      applicable: pages.length,
      checked: pages.map((page) => page.url),
      findings: pages.flatMap((page): Finding[] => {
        const worth = page.opportunities
          .map((item) => ({
            item,
            ms: (item.savings.LCP ?? 0) + (item.savings.FCP ?? 0) + (item.savings.TBT ?? 0),
          }))
          .filter(({ item, ms }) => ms >= SAVINGS_MS || (item.bytes ?? 0) >= SAVINGS_BYTES)
          .sort((a, b) => b.ms - a.ms || (b.item.bytes ?? 0) - (a.item.bytes ?? 0))
          .slice(0, 6);
        if (worth.length === 0) {
          return [];
        }
        const evidence: EvidenceItem[] = [
          { kind: 'url', label: 'Page', url: page.url },
          evidenceList(
            'Opportunities',
            worth.map(({ item, ms }) =>
              [item.title, item.displayValue, ms > 0 ? `≈ ${formatMs(ms)} faster` : null]
                .filter(Boolean)
                .join(' · '),
            ),
          ),
        ];
        return [
          {
            entityKey: page.url,
            pageUrl: page.url,
            detail: `${worth.length} opportunit${worth.length === 1 ? 'y' : 'ies'}`,
            evidence,
          },
        ];
      }),
    };
  },
});

export const originCoreWebVitals = defineRule<PerformanceAuditInput>({
  ...performance,
  id: 'seo.performance.origin_cwv',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'SITE',
  title: 'The store fails Core Web Vitals for real users',
  description:
    'Across the whole store, Chrome users’ LCP, INP or CLS (75th percentile, last 28 days) is outside Google’s “good” range — the assessment Search uses.',
  recommendation:
    'Fix the page-level LCP, INP and CLS findings, starting with the most visited templates.',
  evaluate(input) {
    const origin = input.originField;
    if (!origin) {
      return { applicable: 0, findings: [] };
    }
    const checks = [
      ['lcp', origin.lcpMs],
      ['inp', origin.inpMs],
      ['cls', origin.cls],
    ] as const;
    const failing = checks.flatMap(([metric, value]) => {
      const rating = value === null ? 'GOOD' : cwvRating(metric, value);
      return value === null || rating === 'GOOD'
        ? []
        : [
            {
              text: `${metric.toUpperCase()} ${formatMetric(metric, value)}`,
              poor: rating === 'POOR',
            },
          ];
    });
    if (checks.every(([, value]) => value === null)) {
      return { applicable: 0, findings: [] };
    }
    return {
      applicable: 1,
      checked: ['origin-cwv'],
      findings:
        failing.length === 0
          ? []
          : [
              {
                entityKey: 'origin-cwv',
                severity: failing.some((item) => item.poor) ? 'HIGH' : 'MEDIUM',
                detail: failing.map((item) => item.text).join(', '),
                evidence: [
                  {
                    kind: 'table',
                    label: `Real users${origin.period ? `, ${origin.period}` : ''}`,
                    columns: ['Metric', '75th percentile', 'Good'],
                    rows: checks.map(([metric, value]) => [
                      metric.toUpperCase(),
                      value === null ? 'no data' : formatMetric(metric, value),
                      goodUpTo(metric),
                    ]),
                  },
                ],
              },
            ],
    };
  },
});
