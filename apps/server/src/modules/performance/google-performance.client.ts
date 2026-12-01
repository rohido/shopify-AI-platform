import { Inject, Injectable } from '@nestjs/common';
import type {
  FieldMetrics,
  LabMetrics,
  PerformanceOpportunity,
  PerformanceStrategy,
} from '@qa/core';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';

/**
 * PageSpeed Insights (lab: Lighthouse on Google's servers) and the Chrome UX Report API (real users)
 * for P7-04. Google fetches the store, so no request to user-supplied URLs leaves our network.
 */

export interface PerformanceEndpoints {
  pagespeed: string;
  crux: string;
}

/** Google's public API endpoints (fixed service identifiers); tests inject a local mock. */
export const GOOGLE_PERFORMANCE_ENDPOINTS: PerformanceEndpoints = {
  pagespeed: 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed',
  crux: 'https://chromeuxreport.googleapis.com/v1/records:queryRecord',
};
export const PERFORMANCE_ENDPOINTS = Symbol('PERFORMANCE_ENDPOINTS');

/** A Lighthouse run takes 10–40 s on Google's side. */
const PAGESPEED_TIMEOUT_MS = 90_000;
const CRUX_TIMEOUT_MS = 15_000;

/** The quota is exhausted (HTTP 429): retrying now won't help. */
export class PerformanceQuotaError extends Error {}

// ---------- PageSpeed Insights ----------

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

const pagespeedSchema = z.object({
  lighthouseResult: z
    .object({
      lighthouseVersion: z.string().optional(),
      runtimeError: z.object({ code: z.string(), message: z.string().optional() }).optional(),
      categories: z
        .object({ performance: z.object({ score: z.number().nullable().optional() }).optional() })
        .optional(),
      audits: z.record(z.string(), auditSchema).default({}),
    })
    .loose(),
});

export interface LabRun {
  lab: LabMetrics;
  opportunities: PerformanceOpportunity[];
}

const apiErrorSchema = z.object({ error: z.object({ message: z.string().optional() }).loose() });

function numeric(audits: Record<string, z.infer<typeof auditSchema>>, id: string): number | null {
  const value = audits[id]?.numericValue;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Lighthouse audits that estimate savings and did not pass (opportunities and insights). */
function opportunitiesOf(
  audits: Record<string, z.infer<typeof auditSchema>>,
): PerformanceOpportunity[] {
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

/** Parses a runPagespeed response; exported for tests. */
export function parsePagespeed(body: unknown): LabRun {
  const result = pagespeedSchema.parse(body).lighthouseResult;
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

// ---------- Chrome UX Report ----------

const dateSchema = z.object({ year: z.number(), month: z.number(), day: z.number() });
const cruxSchema = z.object({
  record: z.object({
    metrics: z
      .record(
        z.string(),
        z
          .object({ percentiles: z.object({ p75: z.union([z.number(), z.string()]) }).optional() })
          .loose(),
      )
      .default({}),
    collectionPeriod: z.object({ firstDate: dateSchema, lastDate: dateSchema }).optional(),
  }),
});

const day = (date: z.infer<typeof dateSchema>): string =>
  `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;

/** Parses a records:queryRecord response; exported for tests. */
export function parseCrux(body: unknown): FieldMetrics {
  const { metrics, collectionPeriod } = cruxSchema.parse(body).record;
  // ms metrics are integers; CLS is a decimal encoded as a string.
  const p75 = (name: string): number | null => {
    const value = Number(metrics[name]?.percentiles?.p75);
    return metrics[name]?.percentiles && Number.isFinite(value) ? value : null;
  };
  return {
    lcpMs: p75('largest_contentful_paint'),
    inpMs: p75('interaction_to_next_paint'),
    cls: p75('cumulative_layout_shift'),
    fcpMs: p75('first_contentful_paint'),
    ttfbMs: p75('experimental_time_to_first_byte'),
    period: collectionPeriod
      ? `${day(collectionPeriod.firstDate)} – ${day(collectionPeriod.lastDate)}`
      : null,
  };
}

const CRUX_METRICS = [
  'largest_contentful_paint',
  'interaction_to_next_paint',
  'cumulative_layout_shift',
  'first_contentful_paint',
  'experimental_time_to_first_byte',
];

@Injectable()
export class GooglePerformanceClient {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PERFORMANCE_ENDPOINTS) private readonly endpoints: PerformanceEndpoints,
  ) {}

  get configured(): boolean {
    return this.config.pagespeedApiKey !== null;
  }

  /** One Lighthouse run of `url` on Google's servers. */
  async lab(url: string, strategy: PerformanceStrategy): Promise<LabRun> {
    const request = new URL(this.endpoints.pagespeed);
    request.searchParams.set('url', url);
    request.searchParams.set('strategy', strategy.toLowerCase());
    request.searchParams.set('category', 'performance');
    request.searchParams.set('key', this.key());
    const response = await fetch(request, { signal: AbortSignal.timeout(PAGESPEED_TIMEOUT_MS) });
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 429) {
      throw new PerformanceQuotaError('PageSpeed Insights quota exhausted');
    }
    if (!response.ok) {
      const message = apiErrorSchema.safeParse(body).data?.error.message;
      throw new Error(
        message ? message.slice(0, 300) : `PageSpeed Insights answered HTTP ${response.status}`,
      );
    }
    return parsePagespeed(body);
  }

  /** Real-user metrics for a URL or an origin; null when Chrome has too little data. */
  async field(
    target: { url: string } | { origin: string },
    strategy: PerformanceStrategy,
  ): Promise<FieldMetrics | null> {
    const request = new URL(this.endpoints.crux);
    request.searchParams.set('key', this.key());
    const response = await fetch(request, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...target,
        formFactor: strategy === 'MOBILE' ? 'PHONE' : 'DESKTOP',
        metrics: CRUX_METRICS,
      }),
      signal: AbortSignal.timeout(CRUX_TIMEOUT_MS),
    });
    if (response.status === 404) {
      return null;
    }
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 429) {
      throw new PerformanceQuotaError('Chrome UX Report quota exhausted');
    }
    if (!response.ok) {
      const message = apiErrorSchema.safeParse(body).data?.error.message;
      throw new Error(
        message ? message.slice(0, 300) : `Chrome UX Report answered HTTP ${response.status}`,
      );
    }
    return parseCrux(body);
  }

  private key(): string {
    if (!this.config.pagespeedApiKey) {
      throw new Error('PAGESPEED_API_KEY is not configured');
    }
    return this.config.pagespeedApiKey;
  }
}
