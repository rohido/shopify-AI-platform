import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CRITICAL_SCORE_CAP,
  defineRule,
  issueFingerprint,
  overallScore,
  type RuleExecution,
  type RuleMeta,
  ruleCatalog,
  runRules,
  scoreModule,
} from '../src/index.js';

type Input = { values: number[] };

const meta = (id: string, overrides: Partial<RuleMeta> = {}): RuleMeta => ({
  id,
  module: 'SEO',
  category: 'SEO',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'PAGE',
  title: id,
  description: 'test rule',
  recommendation: 'fix it',
  ...overrides,
});

/** Flags every value above a tunable threshold. */
const aboveThreshold = defineRule<Input, { max: number }>({
  ...meta('test.values.above'),
  options: z.object({ max: z.number().default(10) }),
  evaluate: (input, { max }) => ({
    applicable: input.values.length,
    findings: input.values
      .filter((v) => v > max)
      .map((v) => ({ entityKey: `v:${v}`, evidence: [] })),
    checked: input.values.map((v) => `v:${v}`),
  }),
});

const crashing = defineRule<Input>({
  ...meta('test.values.crash'),
  evaluate: () => {
    throw new Error('boom');
  },
});

const informational = defineRule<Input>({
  ...meta('test.values.info', { severity: 'INFO', findingType: 'INFO' }),
  evaluate: (input) => ({
    applicable: 1,
    findings: [{ entityKey: 'site', evidence: [] }],
    checked: [String(input.values.length)],
  }),
});

describe('runRules', () => {
  it('isolates a crashing rule and keeps running the others', () => {
    const result = runRules([crashing, aboveThreshold], { values: [5, 20] });
    expect(result.executions.map((e) => [e.rule.id, e.status, e.error])).toEqual([
      ['test.values.crash', 'ERRORED', 'boom'],
      ['test.values.above', 'EXECUTED', null],
    ]);
    expect(result.findings).toHaveLength(1);
  });

  it('marks rules with nothing to judge as not applicable', () => {
    expect(runRules([aboveThreshold], { values: [] }).executions[0]?.status).toBe('NOT_APPLICABLE');
  });

  it('never counts informational findings as failures', () => {
    const [execution] = runRules([informational], { values: [1] }).executions;
    expect(execution).toMatchObject({ status: 'EXECUTED', failed: 0 });
  });

  it('reports evaluated and flagged entities as checked', () => {
    const [execution] = runRules([aboveThreshold], { values: [5, 20] }).executions;
    expect([...(execution?.checked ?? [])].sort()).toEqual(['v:20', 'v:5']);
  });

  it('applies project overrides: disable, severity, weight and options', () => {
    const input = { values: [5, 20] };
    expect(
      runRules([aboveThreshold], input, { 'test.values.above': { enabled: false } }).executions,
    ).toEqual([]);

    const tuned = runRules([aboveThreshold], input, {
      'test.values.above': { severity: 'CRITICAL', weight: 2, options: { max: 1 } },
    });
    expect(tuned.findings.map((f) => f.severity)).toEqual(['CRITICAL', 'CRITICAL']);
    expect(tuned.executions[0]?.rule).toMatchObject({ severity: 'CRITICAL', weight: 2 });
  });

  it('falls back to default options when an override is invalid', () => {
    const result = runRules(
      [aboveThreshold],
      { values: [5, 20] },
      { 'test.values.above': { options: { max: 'ten' } } },
    );
    expect(result.findings.map((f) => f.finding.entityKey)).toEqual(['v:20']);
  });

  it('keeps informational findings INFO even under a severity override', () => {
    const result = runRules(
      [informational],
      { values: [1] },
      { 'test.values.info': { severity: 'HIGH' } },
    );
    expect(result.findings[0]?.severity).toBe('INFO');
  });
});

describe('issueFingerprint', () => {
  it('is stable and depends only on project, rule, entity and discriminator', () => {
    const base = issueFingerprint('p1', 'seo.title.missing', 'https://a.com/x');
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(issueFingerprint('p1', 'seo.title.missing', 'https://a.com/x')).toBe(base);
    expect(issueFingerprint('p2', 'seo.title.missing', 'https://a.com/x')).not.toBe(base);
    expect(issueFingerprint('p1', 'seo.h1.missing', 'https://a.com/x')).not.toBe(base);
    expect(issueFingerprint('p1', 'seo.title.missing', 'https://a.com/y')).not.toBe(base);
    expect(issueFingerprint('p1', 'seo.title.missing', 'https://a.com/x', 'img-1')).not.toBe(base);
  });

  it('cannot be confused by separators inside the parts', () => {
    expect(issueFingerprint('p', 'r', 'a|b', 'c')).not.toBe(issueFingerprint('p', 'r', 'a', 'b|c'));
  });
});

describe('scoring', () => {
  const execution = (
    severity: RuleMeta['severity'],
    applicable: number,
    failed: number,
    extra: Partial<RuleMeta> = {},
  ): RuleExecution => ({
    rule: meta(`r.${severity}.${applicable}.${failed}`, { severity, ...extra }),
    status: applicable > 0 ? 'EXECUTED' : 'NOT_APPLICABLE',
    applicable,
    failed,
    error: null,
    durationMs: 0,
    checked: new Set(),
    partial: false,
  });

  it('scores 100 when everything passes and ignores non-applicable rules', () => {
    const score = scoreModule({
      executions: [execution('HIGH', 10, 0), execution('CRITICAL', 0, 0)],
      findings: [],
    });
    expect(score).toMatchObject({ score: 100, totalChecks: 1, passedChecks: 1, failedChecks: 0 });
  });

  it('never says 100 while something counts against the store', () => {
    // One serious defect among many checks: 99.8 % of the weight passes.
    const score = scoreModule({
      executions: [execution('HIGH', 60, 1), execution('HIGH', 1, 0), execution('HIGH', 1, 0)],
      findings: [],
    });
    expect(score).toMatchObject({ score: 99, failedChecks: 1 });
    // What is only for information weighs nothing, so it doesn't spoil a perfect score.
    const informed = scoreModule({
      executions: [execution('HIGH', 60, 0), execution('INFO', 2, 2)],
      findings: [],
    });
    expect(informed.score).toBe(100);
    expect(overallScore([100, 100, 100, 99])).toBe(99);
    expect(overallScore([100, null, 100])).toBe(100);
  });

  it('uses proportional pass ratios so large catalogues do not dominate', () => {
    const score = scoreModule({
      executions: [execution('MEDIUM', 1000, 100), execution('MEDIUM', 2, 0)],
      findings: [],
    });
    expect(score.score).toBe(95);
    expect(score.failedChecks).toBe(1);
  });

  it('weights by severity, rule weight and confidence', () => {
    const highFails = scoreModule({
      executions: [execution('HIGH', 1, 1), execution('LOW', 1, 0)],
      findings: [],
    });
    const lowFails = scoreModule({
      executions: [execution('HIGH', 1, 0), execution('LOW', 1, 1)],
      findings: [],
    });
    expect(highFails.score).toBe(Math.round((1 / 7) * 100));
    expect(lowFails.score).toBe(Math.round((6 / 7) * 100));
    const discounted = scoreModule({
      executions: [execution('HIGH', 1, 1, { confidence: 0.5 }), execution('HIGH', 1, 0)],
      findings: [],
    });
    expect(discounted.score).toBe(Math.round((6 / 9) * 100));
  });

  it('caps the score when a critical finding exists', () => {
    const rule = meta('r.critical', { severity: 'CRITICAL' });
    const score = scoreModule({
      executions: [execution('CRITICAL', 100, 1), execution('LOW', 50, 0)],
      findings: [
        { rule, finding: { entityKey: 'x', evidence: [] }, severity: 'CRITICAL', confidence: 1 },
      ],
    });
    expect(score.score).toBe(CRITICAL_SCORE_CAP);
    expect(score.findingsBySeverity.CRITICAL).toBe(1);
  });

  it('returns null when no weighted check ran (never a fake 0)', () => {
    expect(scoreModule({ executions: [execution('INFO', 3, 0)], findings: [] }).score).toBeNull();
    expect(scoreModule({ executions: [], findings: [] }).score).toBeNull();
  });

  it('stays within 0–100, is deterministic, and never improves when a failure is added', () => {
    let seed = 42;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const severities = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] as const;
    for (let trial = 0; trial < 200; trial += 1) {
      const executions = Array.from({ length: 1 + Math.floor(random() * 12) }, () => {
        const applicable = 1 + Math.floor(random() * 50);
        const severity = severities[Math.floor(random() * 4)] ?? 'LOW';
        return execution(severity, applicable, Math.floor(random() * applicable));
      });
      const score = scoreModule({ executions, findings: [] }).score ?? 0;
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(100);
      expect(scoreModule({ executions, findings: [] }).score ?? 0).toBe(score);
      const target = executions.find((e) => e.failed < e.applicable);
      if (target) {
        target.failed += 1;
        expect(scoreModule({ executions, findings: [] }).score ?? 0).toBeLessThanOrEqual(score);
      }
    }
  });

  it('averages module scores that exist', () => {
    expect(overallScore([80, null, 60])).toBe(70);
    expect(overallScore([null, null])).toBeNull();
  });
});

describe('ruleCatalog', () => {
  it('lists every rule once with a well-formed id and default options', () => {
    const catalog = ruleCatalog();
    const ids = catalog.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const rule of catalog) {
      expect(rule.id).toMatch(/^(seo|sec|content|ui|ux)\.[a-z0-9_]+\.[a-z0-9_]+$/);
      const prefixes: Partial<Record<string, string>> = {
        SEO: 'seo.',
        SECURITY: 'sec.',
        CONTENT: 'content.',
        UI: 'ui.',
        UX: 'ux.',
      };
      expect(rule.id.startsWith(prefixes[rule.module] ?? '?')).toBe(true);
      expect(rule.description.length).toBeGreaterThan(10);
      expect(rule.recommendation.length).toBeGreaterThan(10);
    }
    expect(catalog.find((rule) => rule.id === 'seo.title.length')?.defaultOptions).toEqual({
      min: 30,
      max: 60,
    });
    expect(catalog.find((rule) => rule.id === 'seo.title.missing')?.defaultOptions).toBeNull();
  });
});
