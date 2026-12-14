import type { ContentIssueType } from '@qa/engine';
import { describe, expect, it } from 'vitest';
import type { LabelledItem } from './content-set.js';
import { DEFAULT_QUALITY_BAR, meetsBar, scoreOutcomes } from './scoring.js';

const item = (expected: ContentIssueType[], acceptable: ContentIssueType[] = []): LabelledItem => ({
  id: `item-${expected.join('-') || 'clean'}`,
  subject: { kind: 'PRODUCT', title: 'T', body: 'B', category: null },
  expected,
  acceptable,
  evidence: [],
});

describe('eval scoring', () => {
  it('scores a perfect model at 100%', () => {
    const score = scoreOutcomes([
      { item: item(['GRAMMAR']), reported: ['GRAMMAR'] },
      { item: item([]), reported: [] },
      { item: item(['THIN'], ['INCOMPLETE']), reported: ['THIN', 'INCOMPLETE'] },
    ]);
    expect(score).toMatchObject({ precision: 1, recall: 1, f1: 1, cleanFalseAlarms: 0, failed: 0 });
    expect(meetsBar(score, DEFAULT_QUALITY_BAR)).toBe(true);
  });

  it('counts misses, false alarms and failed requests per type', () => {
    const score = scoreOutcomes([
      { item: item(['GRAMMAR']), reported: ['CONTRADICTION'] },
      { item: item([]), reported: ['GRAMMAR'] },
      { item: item(['PLACEHOLDER']), reported: null },
      { item: item(['PLACEHOLDER']), reported: ['PLACEHOLDER'] },
    ]);
    expect(score.perType.GRAMMAR).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(score.perType.PLACEHOLDER).toMatchObject({ recall: 0.5, precision: 1 });
    expect(score.perType.THIN).toMatchObject({ precision: null, recall: null });
    expect(score).toMatchObject({
      precision: 1 / 3,
      recall: 1 / 3,
      cleanFalseAlarms: 1,
      failed: 1,
    });
    expect(meetsBar(score, DEFAULT_QUALITY_BAR)).toBe(false);
  });

  it('misses the bar on too many failed requests, however good the answers', () => {
    const outcomes = Array.from({ length: 10 }, (_, index) =>
      index < 2
        ? { item: item(['GRAMMAR']), reported: null }
        : { item: item(['GRAMMAR']), reported: ['GRAMMAR' as const] },
    );
    const score = scoreOutcomes(outcomes);
    expect(score).toMatchObject({ precision: 1, recall: 0.8, failed: 2 });
    expect(meetsBar(score, DEFAULT_QUALITY_BAR)).toBe(false);
  });
});
