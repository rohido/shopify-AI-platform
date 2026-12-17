import { type CwvMetric, cwvRating, type LabMetrics, type PerformancePage } from '@qa/core';

/**
 * What several lab runs say about a page (S-019). Runs of the same page differ: its files weren't at
 * the CDN's nearest place yet, the store's server was busy, the machine had other work. All of that
 * makes a run slower and nothing makes one faster than the page is, so of every metric the best
 * value counts, and a page that comes out well once needn't be measured again.
 */

/** The metrics judged on a lab run, with where real users' value for the same is, if there is one. */
const JUDGED = [
  ['lcp', 'lcpMs', 'lcpMs'],
  ['cls', 'cls', 'cls'],
  ['tbt', 'tbtMs', null],
  ['ttfb', 'ttfbMs', 'ttfbMs'],
] as const satisfies readonly (readonly [
  CwvMetric,
  keyof LabMetrics,
  keyof NonNullable<PerformancePage['field']> | null,
])[];

/** Whether another run could change the verdict: the page wasn't measured, or a finding would rest on this run. */
export function needsAnotherRun({ lab, field }: PerformancePage): boolean {
  if (!lab) {
    return true;
  }
  return JUDGED.some(([metric, inLab, inField]) => {
    const value = lab[inLab];
    const ofUsers = inField ? (field?.[inField] ?? null) : null;
    return value !== null && ofUsers === null && cwvRating(metric, value) !== 'GOOD';
  });
}

const least = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.min(a, b);

/** Both measurements of a page in one: each metric's best value, and what the faster run found. */
export function bestOfRuns(one: PerformancePage, other: PerformancePage): PerformancePage {
  const runs = one.runs + other.runs;
  if (!one.lab || !other.lab) {
    return { ...(one.lab ? one : other), runs };
  }
  const a = one.lab;
  const b = other.lab;
  const faster = (b.score ?? 0) > (a.score ?? 0) ? other : one;
  return {
    ...faster,
    runs,
    lab: {
      ...(faster === other ? b : a),
      lcpMs: least(a.lcpMs, b.lcpMs),
      cls: least(a.cls, b.cls),
      tbtMs: least(a.tbtMs, b.tbtMs),
      fcpMs: least(a.fcpMs, b.fcpMs),
      speedIndexMs: least(a.speedIndexMs, b.speedIndexMs),
      ttfbMs: least(a.ttfbMs, b.ttfbMs),
    },
  };
}
