import { CONTENT_ISSUE_TYPES, type ContentIssueType, verifiedContentIssues } from '@qa/engine';
import { describe, expect, it } from 'vitest';
import { contentQualitySet, type LabelledItem } from './content-set.js';

const set = contentQualitySet();
const products = set.filter((item) => item.subject.kind === 'PRODUCT');
const articles = set.filter((item) => item.subject.kind === 'ARTICLE');
const clean = (items: LabelledItem[]) => items.filter((item) => item.expected.length === 0);
const ofType = (type: ContentIssueType) => set.filter((item) => item.expected.includes(type));

/** What a perfect model would answer: each injected defect, quoted where it has words. */
const oracleAnswer = (item: LabelledItem) => ({
  issues: item.expected.map((type) => ({
    type,
    quote: item.evidence[0] ?? null,
    explanation: 'Injected',
    suggestion: null,
    confidence: 0.9,
  })),
});

describe('content-quality eval set (P12-05)', () => {
  it('holds 100 products and 20 articles, a fifth of them clean, each with a unique id', () => {
    expect([products.length, articles.length]).toEqual([100, 20]);
    expect([clean(products).length, clean(articles).length]).toEqual([20, 5]);
    expect(new Set(set.map((item) => item.id)).size).toBe(set.length);
    expect(contentQualitySet()).toEqual(set);
  });

  it('covers every issue type, one defect per item', () => {
    for (const type of CONTENT_ISSUE_TYPES) {
      expect(ofType(type).length, type).toBeGreaterThanOrEqual(8);
    }
    expect(set.every((item) => item.expected.length <= 1)).toBe(true);
    expect(ofType('INCOMPLETE').every((item) => item.subject.kind === 'PRODUCT')).toBe(true);
  });

  it('puts every defect’s words in the text, where a model can quote them', () => {
    for (const item of set) {
      const kept = verifiedContentIssues(item.subject, oracleAnswer(item)).map(
        (issue) => issue.type,
      );
      expect(kept, item.id).toEqual(item.expected);
      for (const evidence of item.evidence) {
        expect(item.subject.body, item.id).toContain(evidence);
      }
    }
  });

  it('changes only what the defect needs', () => {
    const cleanBody = (item: LabelledItem) =>
      set.find(
        (other) =>
          other.subject.title === item.subject.title &&
          other.subject.kind === item.subject.kind &&
          other.expected.length === 0,
      )?.subject.body ?? '';
    for (const item of ofType('UNIT_INCONSISTENCY')) {
      const before = cleanBody(item);
      expect(item.subject.body).not.toBe(before);
      expect(item.subject.body.length - before.length).toBeLessThan(15);
    }
    for (const item of ofType('GRAMMAR')) {
      expect(item.evidence).toHaveLength(2);
      expect(cleanBody(item)).not.toContain(item.evidence[0]);
    }
    // Clean texts carry none of the placeholders, thin lines or contradictions.
    const injected = [...ofType('PLACEHOLDER'), ...ofType('CONTRADICTION')].flatMap(
      (item) => item.evidence,
    );
    for (const item of clean(set)) {
      for (const words of injected) {
        expect(item.subject.body, item.id).not.toContain(words);
      }
    }
  });
});
