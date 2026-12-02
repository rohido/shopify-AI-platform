import type { LabMetrics, PerformanceOpportunity } from '@qa/core';
import { z } from 'zod';

/**
 * A Lighthouse result (LHR), whoever ran it: PageSpeed Insights returns one as `lighthouseResult`,
 * the local fallback (P7-06) gets one from Lighthouse directly. Validated like any external input.
 */

const auditSchema = z
  .object({
    title: z.string().optional(),
    score: z.number().nullable().optional(),
    scoreDisplayMode: z.string().optional(),
    displayValue: z.string().optional(),
    numericValue: z.number().optional(),
    metricSavings: z.record(z.string(), z.number()).optional(),
    details: z
      .object({
        type: z.string().optional(),
        overallSavingsBytes: z.number().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();
type Audits = Record<string, z.infer<typeof auditSchema>>;

const lighthouseResultSchema = z
  .object({
    lighthouseVersion: z.string().optional(),
    runtimeError: z.object({ code: z.string(), message: z.string().optional() }).optional(),
    categories: z
      .object({ performance: z.object({ score: z.number().nullable().optional() }).optional() })
      .optional(),
    audits: z.record(z.string(), auditSchema).default({}),
  })
  .loose();

export interface LabRun {
  lab: LabMetrics;
  opportunities: PerformanceOpportunity[];
}

function numeric(audits: Audits, id: string): number | null {
  const value = audits[id]?.numericValue;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Lighthouse audits that estimate savings and did not pass (opportunities and insights). */
function opportunitiesOf(audits: Audits): PerformanceOpportunity[] {
  return Object.entries(audits).flatMap(([id, audit]) => {
    const estimates =
      audit.details?.type === 'opportunity' || audit.scoreDisplayMode === 'metricSavings';
    if (!estimates || audit.score === null || audit.score === undefined || audit.score >= 0.9) {
      return [];
    }
    const savings = Object.fromEntries(
      Object.entries(audit.metricSavings ?? {}).filter(([, value]) => value > 0),
    );
    const bytes = audit.details?.overallSavingsBytes ?? null;
    if (Object.keys(savings).length === 0 && !bytes) {
      return [];
    }
    return [
      { id, title: audit.title ?? id, displayValue: audit.displayValue ?? null, savings, bytes },
    ];
  });
}

/** Lab metrics and opportunities of one run; throws when Lighthouse could not load the page. */
export function parseLighthouseResult(body: unknown): LabRun {
  const result = lighthouseResultSchema.parse(body);
  if (result.runtimeError && result.runtimeError.code !== 'NO_ERROR') {
    throw new Error(
      `Lighthouse could not load the page: ${result.runtimeError.code}${result.runtimeError.message ? ` — ${result.runtimeError.message}` : ''}`,
    );
  }
  const audits = result.audits;
  const score = result.categories?.performance?.score;
  return {
    lab: {
      score: typeof score === 'number' ? Math.round(score * 100) : null,
      lcpMs: numeric(audits, 'largest-contentful-paint'),
      cls: numeric(audits, 'cumulative-layout-shift'),
      tbtMs: numeric(audits, 'total-blocking-time'),
      fcpMs: numeric(audits, 'first-contentful-paint'),
      speedIndexMs: numeric(audits, 'speed-index'),
      ttfbMs: numeric(audits, 'server-response-time'),
      lighthouseVersion: result.lighthouseVersion ?? null,
    },
    opportunities: opportunitiesOf(audits),
  };
}
