import { describe, expect, it } from 'vitest';
import * as ai from '../src/content/rules/ai-rules.js';
import type { ContentIssue, ContentReview } from '../src/index.js';
import { CONTENT_RULES_BY_JOB, contentAiFacts, runRules, scoreModule } from '../src/index.js';
import { article, html, product, runContent, storeInput } from './content-builders.js';

const issue = (
  type: ContentIssue['type'],
  quote: string | null,
  confidence = 0.9,
): ContentIssue => ({
  type,
  quote,
  explanation: `Explains ${type}`,
  suggestion: type === 'GRAMMAR' ? 'breathable' : null,
  confidence,
});

const review = (
  kind: ContentReview['kind'],
  externalId: string,
  issues: ContentIssue[],
  cached = false,
): ContentReview => ({ kind, externalId, issues, model: 'qwen3.7-flash', cached });

describe('AI content rules (P12-03)', () => {
  const shirt = product({ title: 'Linen Shirt' });
  const guide = article({ title: 'Caring for linen' });

  it('wait for a review, and keep earlier findings open without one', () => {
    const { execution } = runContent(ai.productGrammar, storeInput({ products: [shirt] }));
    expect(execution).toMatchObject({ status: 'NOT_APPLICABLE', partial: true });
  });

  it('turn each issue type into one finding per text, quoting it, at the model’s confidence', () => {
    const data = storeInput({
      products: [shirt],
      articles: [guide],
      contentReviews: {
        reviews: [
          review('PRODUCT', shirt.externalId, [
            issue('GRAMMAR', 'breatheable', 0.7),
            issue('GRAMMAR', 'softins', 0.95),
            issue('CONTRADICTION', 'Wrinkle-free cotton'),
          ]),
          review('ARTICLE', guide.externalId, [issue('PLACEHOLDER', 'TBD')], true),
        ],
        unreviewed: [],
      },
    });
    const grammar = runContent(ai.productGrammar, data);
    expect(grammar.execution).toMatchObject({ applicable: 1, partial: false });
    expect(grammar.findings).toEqual([
      expect.objectContaining({
        entityKey: shirt.externalId,
        title: 'Spelling or grammar mistakes in a product description — Linen Shirt',
        detail: 'Explains GRAMMAR',
        confidence: 0.95,
        findingType: 'WARNING',
        severity: 'LOW',
      }),
    ]);
    expect(grammar.findings[0]?.evidence[1]).toEqual({
      kind: 'table',
      label: 'Found by the AI review',
      columns: ['Text', 'Problem', 'Suggested fix'],
      rows: [
        ['breatheable', 'Explains GRAMMAR', 'breathable'],
        ['softins', 'Explains GRAMMAR', 'breathable'],
      ],
    });
    expect(runContent(ai.productContradiction, data).findings).toHaveLength(1);
    expect(runContent(ai.productPlaceholder, data).findings).toEqual([]);

    const placeholder = runContent(ai.articlePlaceholder, data);
    expect(placeholder.findings[0]?.evidence[2]).toEqual({
      kind: 'text',
      label: 'Reviewed by',
      value: 'qwen3.7-flash (AI), text unchanged since its last review',
    });
  });

  it('never moves a score, and is never a defect', () => {
    for (const rule of CONTENT_RULES_BY_JOB['ai-content']) {
      expect(rule.weight, rule.id).toBe(0);
      expect(rule.findingType, rule.id).not.toBe('DEFECT');
    }
    const data = storeInput({
      products: [shirt],
      contentReviews: {
        reviews: [review('PRODUCT', shirt.externalId, [issue('PLACEHOLDER', 'TBD')])],
        unreviewed: [],
      },
    });
    const result = runRules(CONTENT_RULES_BY_JOB['ai-content'], data);
    expect(result.findings).toHaveLength(1);
    // Weight 0 everywhere: AI findings alone leave the module without a score.
    expect(scoreModule(result).score).toBeNull();
  });

  it('calls a text thin only when it is long enough for the word-count rule to pass', () => {
    const short = product({ description: html('Great shirt. Buy now.') });
    const long = product({ description: html('word '.repeat(40)) });
    const data = storeInput({
      products: [short, long],
      contentReviews: {
        reviews: [
          review('PRODUCT', short.externalId, [issue('THIN', null)]),
          review('PRODUCT', long.externalId, [issue('THIN', null)]),
        ],
        unreviewed: [],
      },
    });
    const thin = runContent(ai.productThin, data);
    expect(thin.findings.map((finding) => finding.entityKey)).toEqual([long.externalId]);
    expect(thin.execution).toMatchObject({ applicable: 1 });
    expect(runContent(ai.productThin, data, { minWords: 1 }).findings).toHaveLength(2);
  });

  it('leaves texts it couldn’t review alone, and counts them in the facts', () => {
    const data = storeInput({
      products: [shirt],
      contentReviews: {
        reviews: [review('PRODUCT', shirt.externalId, [issue('GRAMMAR', 'teh')], true)],
        unreviewed: [{ reason: 'BUDGET', count: 3 }],
      },
    });
    expect(runContent(ai.productGrammar, data).execution).toMatchObject({ partial: true });
    expect(contentAiFacts(data)).toEqual({
      kind: 'CONTENT_AI',
      reviewed: 1,
      fromCache: 1,
      withIssues: 1,
      issues: 1,
      unreviewed: [{ reason: 'BUDGET', count: 3 }],
      models: ['qwen3.7-flash'],
    });
  });
});
