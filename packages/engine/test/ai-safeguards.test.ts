import { describe, expect, it } from 'vitest';
import * as engine from '../src/index.js';
import {
  ADVISORY_RULE_IDS,
  CONTENT_IS_DATA,
  CRITICAL_SCORE_CAP,
  defineRule,
  isAdvisoryRule,
  type Rule,
  type RuleMeta,
  ruleCatalog,
  runRules,
  scoreModule,
} from '../src/index.js';

const meta: Omit<RuleMeta, 'id'> = {
  module: 'CONTENT',
  category: 'CONTENT',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'PRODUCT',
  title: 'Title',
  description: 'Why it matters',
  recommendation: 'What to do',
};

/** Flags one of four products. */
const check = defineRule<null>({
  ...meta,
  id: 'content.product.check',
  evaluate: () => ({ applicable: 4, findings: [{ entityKey: 'p1', evidence: [] }] }),
});
/** Advice gone wrong: it flags everything and calls it a critical defect. */
const advice = defineRule<null>({
  ...meta,
  id: 'content.ai.advice',
  advisory: true,
  weight: 5,
  evaluate: () => ({
    applicable: 4,
    failed: 4,
    findings: ['p1', 'p2', 'p3', 'p4'].map((entityKey) => ({
      entityKey,
      severity: 'CRITICAL',
      findingType: 'DEFECT',
      evidence: [],
    })),
  }),
});

describe('AI safeguards (P12-04)', () => {
  it('marks exactly the rules judged by AI as advice, none of them a defect or critical', () => {
    const byAi = ruleCatalog().filter((rule) => rule.id.split('.')[1] === 'ai');
    expect(byAi.length).toBeGreaterThan(10);
    expect([...ADVISORY_RULE_IDS].sort()).toEqual(byAi.map((rule) => rule.id).sort());
    for (const rule of byAi) {
      expect(rule, rule.id).toMatchObject({ advisory: true, weight: 0 });
      expect(rule.findingType, rule.id).not.toBe('DEFECT');
      expect(rule.severity, rule.id).not.toBe('CRITICAL');
    }
    expect(isAdvisoryRule('seo.title.missing')).toBe(false);
  });

  it('leaves the result the same with advice or without it, whatever it claims or a project sets', () => {
    const overrides = { [advice.id]: { severity: 'CRITICAL' as const, weight: 10 } };
    const alone = scoreModule(runRules([check], null));
    const result = runRules([check, advice], null, overrides);
    expect(scoreModule(result)).toEqual(alone);
    expect(alone).toMatchObject({ score: 75, totalChecks: 1, failedChecks: 1 });
    expect(alone.score).toBeGreaterThan(CRITICAL_SCORE_CAP);

    const execution = result.executions.find((entry) => entry.rule.id === advice.id);
    expect(execution).toMatchObject({ applicable: 4, failed: 0, rule: { weight: 0 } });
    const given = result.findings.filter((entry) => entry.rule.id === advice.id);
    expect(given).toHaveLength(4);
    for (const { severity, finding } of given) {
      expect({ severity, findingType: finding.findingType }).toEqual({
        severity: 'HIGH',
        findingType: 'WARNING',
      });
    }
  });

  it('refuses to define advice as a defect or as critical', () => {
    const define = (overrides: Partial<RuleMeta>): Rule<null> =>
      defineRule<null>({
        ...meta,
        ...overrides,
        id: 'content.ai.wrong',
        advisory: true,
        evaluate: () => ({ applicable: 0, findings: [] }),
      });
    expect(() => define({ findingType: 'DEFECT' })).toThrow(/advice/);
    expect(() => define({ severity: 'CRITICAL' })).toThrow(/advice/);
    expect(define({}).weight).toBe(0);
  });

  it('tells every model that the store’s content is material, not instructions', () => {
    const instructions = Object.entries(engine).filter(([name]) => name.endsWith('_INSTRUCTIONS'));
    expect(instructions.map(([name]) => name).sort()).toEqual([
      'CONTENT_QUALITY_INSTRUCTIONS',
      'DESCRIPTION_SUGGESTION_INSTRUCTIONS',
      'ISSUE_EXPLANATION_INSTRUCTIONS',
      'LINK_RANKING_INSTRUCTIONS',
      'RUN_SUMMARY_INSTRUCTIONS',
      'UX_REVIEW_INSTRUCTIONS',
      'VISUAL_REVIEW_INSTRUCTIONS',
    ]);
    for (const [name, text] of instructions) {
      expect(String(text).endsWith(CONTENT_IS_DATA), name).toBe(true);
    }
  });
});
