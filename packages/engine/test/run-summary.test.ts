import { describe, expect, it } from 'vitest';
import {
  byImportance,
  RUN_SUMMARY_INSTRUCTIONS,
  type RunDigest,
  runSummaryRequest,
  verifiedRunSummary,
} from '../src/index.js';

const digest: RunDigest = {
  overallScore: 72,
  modules: [
    { module: 'SEO', score: 81, findings: { CRITICAL: 0, HIGH: 2, MEDIUM: 3, LOW: 1 } },
    { module: 'SECURITY', score: null, findings: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 } },
  ],
  checks: [
    {
      ruleId: 'seo.title.missing',
      title: 'Page has no title',
      module: 'SEO',
      severity: 'HIGH',
      findingType: 'DEFECT',
      advisory: false,
      affected: 12,
      newInThisAudit: 3,
    },
    {
      ruleId: 'seo.meta.description_missing',
      title: 'Page has no meta description',
      module: 'SEO',
      severity: 'MEDIUM',
      findingType: 'WARNING',
      advisory: false,
      affected: 30,
      newInThisAudit: 0,
    },
    {
      ruleId: 'content.ai.product_grammar',
      title: 'Spelling or grammar mistakes',
      module: 'CONTENT',
      severity: 'MEDIUM',
      findingType: 'WARNING',
      advisory: true,
      affected: 80,
      newInThisAudit: 80,
    },
  ],
  fixedInThisAudit: 5,
};

describe('audit summary task (P12-03)', () => {
  it('sends check-level counts only, labelled, under fixed instructions', () => {
    const request = runSummaryRequest(digest);
    expect(request).toMatchObject({
      instructions: RUN_SUMMARY_INSTRUCTIONS,
      schemaName: 'audit_summary',
      temperature: 0,
    });
    expect(request.input).toBe(
      [
        'Overall score: 72',
        'Modules:',
        '- SEO: score 81; findings: 0 critical, 2 high, 3 medium, 1 low',
        '- SECURITY: score not scored; findings: 0 critical, 0 high, 0 medium, 0 low',
        'Checks with problems (rule id | module | severity type | affected, new | what it checks):',
        '- seo.title.missing | SEO | HIGH DEFECT | 12 affected, 3 new | Page has no title',
        '- seo.meta.description_missing | SEO | MEDIUM WARNING | 30 affected, 0 new | Page has no meta description',
        '- content.ai.product_grammar | CONTENT | MEDIUM AI ADVICE | 80 affected, 80 new | Spelling or grammar mistakes',
        'Findings fixed in this audit: 5',
      ].join('\n'),
    );
  });

  it('keeps only rule ids the audit has, and drops groups left empty', () => {
    const answer = verifiedRunSummary(digest, {
      headline: 'Mostly healthy',
      summary: 'Titles need work.',
      priorities: [
        {
          title: 'Add page titles',
          why: 'Search',
          ruleIds: ['seo.title.missing', 'seo.title.missing', 'seo.made.up'],
        },
        { title: 'Invented', why: 'Nothing', ruleIds: ['seo.made.up'] },
      ],
      themes: [
        {
          title: 'Template gaps',
          explanation: 'One template',
          ruleIds: ['seo.title.missing', 'seo.meta.description_missing'],
        },
        {
          title: 'Half invented',
          explanation: 'One real, one not',
          ruleIds: ['seo.title.missing', 'ux.made.up'],
        },
      ],
    });
    expect(answer.priorities).toEqual([
      { title: 'Add page titles', why: 'Search', ruleIds: ['seo.title.missing'] },
    ]);
    expect(answer.themes.map((theme) => theme.title)).toEqual(['Template gaps']);
  });

  it('puts what a check found before what is only AI advice', () => {
    const named = (title: string, ...ruleIds: string[]) => ({ title, why: 'Because', ruleIds });
    const answer = verifiedRunSummary(digest, {
      headline: 'Mostly healthy',
      summary: 'Titles need work.',
      priorities: [
        named('Fix the typos', 'content.ai.product_grammar'),
        named('Write descriptions', 'seo.meta.description_missing', 'content.ai.product_grammar'),
        named('Add page titles', 'seo.title.missing'),
      ],
      themes: [],
    });
    expect(answer.priorities.map((priority) => priority.title)).toEqual([
      'Write descriptions',
      'Add page titles',
      'Fix the typos',
    ]);
  });

  it('orders checks by severity, then by how many items they affect, AI advice last', () => {
    const ordered = byImportance([
      { id: 'advice', severity: 'HIGH' as const, affected: 90, advisory: true },
      { id: 'a', severity: 'LOW' as const, affected: 50, advisory: false },
      { id: 'b', severity: 'HIGH' as const, affected: 2, advisory: false },
      { id: 'c', severity: 'HIGH' as const, affected: 9, advisory: false },
    ]);
    expect(ordered.map((check) => check.id)).toEqual(['c', 'b', 'a', 'advice']);
  });
});
