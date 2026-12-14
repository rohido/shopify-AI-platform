import { CONTENT_ISSUE_TYPES, type ContentIssueType } from '@qa/engine';
import type { LabelledItem } from './content-set.js';

/** How one model did on one item: the issue types it reported, or null when its request failed. */
export interface ItemOutcome {
  item: LabelledItem;
  reported: readonly ContentIssueType[] | null;
}

export interface TypeScore {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  /** Null when nothing of the type was reported (precision) or expected (recall). */
  precision: number | null;
  recall: number | null;
}

export interface QualityScore {
  items: number;
  /** Requests without a usable answer: their expected issues count as missed. */
  failed: number;
  perType: Record<ContentIssueType, TypeScore>;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  /** Share of clean items on which anything was reported. */
  cleanFalseAlarms: number | null;
}

/** What a model must reach to be the default (D-064). */
export interface QualityBar {
  precision: number;
  recall: number;
  cleanFalseAlarms: number;
  /** Share of requests that may fail (throttling, invalid answers). */
  failures: number;
}

/**
 * The first bar (D-064): an advisory check must rarely cry wolf, so precision comes before recall,
 * and a clean text may be flagged at most one time in five. Revisit after the first live run.
 */
export const DEFAULT_QUALITY_BAR: QualityBar = {
  precision: 0.8,
  recall: 0.6,
  cleanFalseAlarms: 0.2,
  failures: 0.05,
};

const ratio = (part: number, whole: number) => (whole === 0 ? null : part / whole);

/**
 * Item-level scoring per issue type: an expected type reported is a hit, one not reported a miss,
 * and a reported type neither expected nor acceptable a false alarm.
 */
export function scoreOutcomes(outcomes: readonly ItemOutcome[]): QualityScore {
  const counts = Object.fromEntries(
    CONTENT_ISSUE_TYPES.map((type) => [type, { tp: 0, fp: 0, fn: 0 }]),
  ) as Record<ContentIssueType, { tp: number; fp: number; fn: number }>;
  let failed = 0;
  let clean = 0;
  let cleanAlarms = 0;
  for (const { item, reported } of outcomes) {
    if (reported === null) {
      failed += 1;
    }
    const found = new Set(reported ?? []);
    for (const type of item.expected) {
      counts[type][found.has(type) ? 'tp' : 'fn'] += 1;
    }
    const allowed = new Set([...item.expected, ...item.acceptable]);
    const alarms = [...found].filter((type) => !allowed.has(type));
    for (const type of alarms) {
      counts[type].fp += 1;
    }
    if (item.expected.length === 0) {
      clean += 1;
      cleanAlarms += alarms.length > 0 ? 1 : 0;
    }
  }
  const perType = Object.fromEntries(
    CONTENT_ISSUE_TYPES.map((type) => {
      const { tp, fp, fn } = counts[type];
      return [
        type,
        {
          truePositives: tp,
          falsePositives: fp,
          falseNegatives: fn,
          precision: ratio(tp, tp + fp),
          recall: ratio(tp, tp + fn),
        },
      ];
    }),
  ) as Record<ContentIssueType, TypeScore>;
  const totals = Object.values(counts).reduce(
    (sum, count) => ({ tp: sum.tp + count.tp, fp: sum.fp + count.fp, fn: sum.fn + count.fn }),
    { tp: 0, fp: 0, fn: 0 },
  );
  const precision = ratio(totals.tp, totals.tp + totals.fp);
  const recall = ratio(totals.tp, totals.tp + totals.fn);
  return {
    items: outcomes.length,
    failed,
    perType,
    precision,
    recall,
    f1:
      precision === null || recall === null || precision + recall === 0
        ? null
        : (2 * precision * recall) / (precision + recall),
    cleanFalseAlarms: ratio(cleanAlarms, clean),
  };
}

export function meetsBar(score: QualityScore, bar: QualityBar): boolean {
  return (
    (score.precision ?? 0) >= bar.precision &&
    (score.recall ?? 0) >= bar.recall &&
    (score.cleanFalseAlarms ?? 0) <= bar.cleanFalseAlarms &&
    score.failed / Math.max(1, score.items) <= bar.failures
  );
}
