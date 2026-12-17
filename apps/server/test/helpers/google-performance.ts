/** Google API response builders shared by the performance unit and integration tests. */

/** Trimmed runPagespeed response in the Lighthouse 13 shape (numericValue in ms, CLS unitless). */
export function pagespeedResponse(
  overrides: { lcpMs?: number; cls?: number; tbtMs?: number; error?: string } = {},
) {
  return {
    lighthouseResult: {
      lighthouseVersion: '13.6.0',
      ...(overrides.error
        ? {
            runtimeError: {
              code: overrides.error,
              message: 'Lighthouse was unable to reliably load the page.',
            },
          }
        : {}),
      categories: { performance: { score: 0.47 } },
      audits: {
        'largest-contentful-paint': {
          numericValue: overrides.lcpMs ?? 5200.4,
          numericUnit: 'millisecond',
          score: 0.1,
        },
        'cumulative-layout-shift': {
          numericValue: overrides.cls ?? 0.04,
          numericUnit: 'unitless',
          score: 0.98,
        },
        'total-blocking-time': {
          numericValue: overrides.tbtMs ?? 690.5,
          numericUnit: 'millisecond',
          score: 0.4,
        },
        'first-contentful-paint': { numericValue: 2100, numericUnit: 'millisecond', score: 0.8 },
        'speed-index': { numericValue: 4300, numericUnit: 'millisecond', score: 0.6 },
        'server-response-time': {
          numericValue: 420,
          numericUnit: 'millisecond',
          score: 1,
          scoreDisplayMode: 'metricSavings',
          metricSavings: { FCP: 0, LCP: 0 },
          details: { type: 'opportunity', overallSavingsMs: 0 },
        },
        'render-blocking-insight': {
          title: 'Render blocking requests',
          score: 0,
          scoreDisplayMode: 'metricSavings',
          displayValue: 'Est savings of 850 ms',
          metricSavings: { FCP: 850, LCP: 0 },
          details: { type: 'table' },
        },
        'unused-javascript': {
          title: 'Reduce unused JavaScript',
          score: 0.5,
          scoreDisplayMode: 'metricSavings',
          displayValue: 'Est savings of 192 KiB',
          metricSavings: { FCP: 0, LCP: 300 },
          details: { type: 'opportunity', overallSavingsMs: 300, overallSavingsBytes: 196_608 },
        },
        'third-parties-insight': {
          title: '3rd parties',
          score: 1,
          scoreDisplayMode: 'metricSavings',
          details: { type: 'table' },
        },
      },
    },
  };
}

/** records:queryRecord response; CLS p75 is a decimal string like the real API sends. */
export function cruxResponse(
  target: { url?: string; origin?: string },
  metrics: { lcpMs?: number; inpMs?: number; cls?: string },
) {
  const percentile = (value: number | string | undefined) =>
    value === undefined ? {} : { percentiles: { p75: value }, histogram: [] };
  return {
    record: {
      key: { ...target, formFactor: 'PHONE' },
      metrics: Object.fromEntries(
        [
          ['largest_contentful_paint', metrics.lcpMs],
          ['interaction_to_next_paint', metrics.inpMs],
          ['cumulative_layout_shift', metrics.cls],
        ]
          .filter(([, value]) => value !== undefined)
          .map(([name, value]) => [name, percentile(value)]),
      ),
      collectionPeriod: {
        firstDate: { year: 2026, month: 11, day: 1 },
        lastDate: { year: 2026, month: 11, day: 28 },
      },
    },
  };
}
