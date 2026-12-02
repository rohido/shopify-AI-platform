import { z } from 'zod';

/**
 * Page performance (P7-04): lab measurements from Lighthouse (PageSpeed Insights, or our worker as a
 * fallback) and real-user Core Web Vitals from the Chrome UX Report, per sampled page.
 */

export const PERFORMANCE_STRATEGIES = ['MOBILE', 'DESKTOP'] as const;
export type PerformanceStrategy = (typeof PERFORMANCE_STRATEGIES)[number];

/**
 * Who ran Lighthouse: PageSpeed Insights (Google's servers, with real-user data from CrUX) or our
 * own worker (P7-06: password-protected stores or no API key; lab only, values vary by hardware).
 */
export const PERFORMANCE_SOURCES = ['PAGESPEED', 'LOCAL'] as const;
export type PerformanceSource = (typeof PERFORMANCE_SOURCES)[number];

/** Google's published good / poor boundaries (75th percentile); TBT uses Lighthouse's scoring. */
export const CWV_THRESHOLDS = {
  lcp: { good: 2500, poor: 4000, unit: 'ms' },
  inp: { good: 200, poor: 500, unit: 'ms' },
  cls: { good: 0.1, poor: 0.25, unit: '' },
  tbt: { good: 200, poor: 600, unit: 'ms' },
  ttfb: { good: 800, poor: 1800, unit: 'ms' },
} as const;
export type CwvMetric = keyof typeof CWV_THRESHOLDS;

/** good / needs improvement / poor for a metric value. */
export function cwvRating(metric: CwvMetric, value: number): 'GOOD' | 'NEEDS_IMPROVEMENT' | 'POOR' {
  const { good, poor } = CWV_THRESHOLDS[metric];
  return value <= good ? 'GOOD' : value > poor ? 'POOR' : 'NEEDS_IMPROVEMENT';
}

/** 75th percentile of real Chrome users over the last 28 days (CrUX), for a URL or an origin. */
export const fieldMetricsSchema = z.object({
  lcpMs: z.number().nullable(),
  inpMs: z.number().nullable(),
  cls: z.number().nullable(),
  fcpMs: z.number().nullable(),
  ttfbMs: z.number().nullable(),
  /** Collection window, e.g. `2026-11-01 – 2026-11-28`. */
  period: z.string().nullable(),
});
export type FieldMetrics = z.infer<typeof fieldMetricsSchema>;

/** One Lighthouse run on simulated hardware and network. */
export const labMetricsSchema = z.object({
  /** Lighthouse performance score, 0–100. */
  score: z.number().nullable(),
  lcpMs: z.number().nullable(),
  cls: z.number().nullable(),
  tbtMs: z.number().nullable(),
  fcpMs: z.number().nullable(),
  speedIndexMs: z.number().nullable(),
  /** Root document response time. */
  ttfbMs: z.number().nullable(),
  lighthouseVersion: z.string().nullable(),
});
export type LabMetrics = z.infer<typeof labMetricsSchema>;

export const performanceOpportunitySchema = z.object({
  id: z.string(),
  title: z.string(),
  displayValue: z.string().nullable(),
  /** Estimated savings per metric (FCP, LCP, TBT, INP in ms; CLS unitless), as Lighthouse states them. */
  savings: z.record(z.string(), z.number()),
  bytes: z.number().nullable(),
});
export type PerformanceOpportunity = z.infer<typeof performanceOpportunitySchema>;

export const performancePageSchema = z.object({
  url: z.string(),
  pageType: z.string(),
  lab: labMetricsSchema.nullable(),
  field: fieldMetricsSchema.nullable(),
  opportunities: z.array(performanceOpportunitySchema),
  /** Why the page could not be measured, when it couldn't. */
  error: z.string().nullable(),
});
export type PerformancePage = z.infer<typeof performancePageSchema>;
