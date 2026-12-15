import { DEFAULT_AUDIT_CONFIGURATION, DEFAULT_PLANS, type Plan } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { browserSecondsOf, withinPlan } from './usage.service.js';

const planOf = (id: string): Plan => {
  const plan = DEFAULT_PLANS[id];
  if (!plan) {
    throw new Error(`No plan ${id}`);
  }
  return plan;
};

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 15, 10, 0, seconds));
const job = (jobType: string, from: number | null, to: number | null, result: unknown = null) => ({
  jobType,
  startedAt: from === null ? null : at(from),
  completedAt: to === null ? null : at(to),
  result,
});
const performance = (source: 'PAGESPEED' | 'LOCAL') => ({
  facts: {
    kind: 'PERFORMANCE',
    strategy: 'MOBILE',
    source,
    pages: [],
    origin: null,
    fieldDataQueried: false,
  },
});

describe('usage metering (P13-01)', () => {
  it('cuts an audit’s settings to what the plan covers, and leaves the rest alone', () => {
    const wanted = {
      ...DEFAULT_AUDIT_CONFIGURATION,
      maxPages: 200,
      enableAiUxReview: true,
      enableFigmaComparison: true,
    };
    expect(withinPlan(wanted, planOf('INTERNAL'))).toEqual(wanted);
    expect(withinPlan(wanted, planOf('FREE'))).toEqual({
      ...wanted,
      maxPages: 50,
      enableAiAnalysis: false,
      enableAiUxReview: false,
      enableFigmaComparison: false,
    });
    // A plan never raises a limit the project set lower, or turns on what it left off.
    const modest = { ...DEFAULT_AUDIT_CONFIGURATION, maxPages: 10, enableAiAnalysis: false };
    expect(withinPlan(modest, planOf('PRO'))).toEqual(modest);
  });

  it('counts the time browser jobs ran, up to now for one just stopped', () => {
    const jobs = [
      job('discovery', 0, 30),
      job('seo-audit', 30, 31),
      job('ui-audit', 30, 90),
      job('ux-audit', 40, null),
      job('ux-audit', null, null),
    ];
    expect(browserSecondsOf(jobs, at(100))).toBe(60 + 60);
    expect(browserSecondsOf([], at(100))).toBe(0);
  });

  it('counts the performance job only when it measured pages in its own browser', () => {
    const measured = (source: 'PAGESPEED' | 'LOCAL') =>
      browserSecondsOf([job('performance-audit', 0, 45, performance(source))], at(60));
    expect(measured('LOCAL')).toBe(45);
    expect(measured('PAGESPEED')).toBe(0);
    expect(browserSecondsOf([job('performance-audit', 0, 45, { reason: 'X' })], at(60))).toBe(0);
  });
});
