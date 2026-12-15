import { describe, expect, it } from 'vitest';
import {
  REVIEW_REGIONS,
  type VisualReviewSubject,
  verifiedVisualReview,
  visualChangeTolerance,
  visualReviewRequest,
} from '../src/index.js';

const subject: VisualReviewSubject = {
  path: '/products/linen-shirt',
  viewport: { name: 'mobile', width: 390, height: 844 },
  changedRatio: 0.0834,
  heightChange: 120,
  regions: [
    { x: 0, y: 0, width: 390, height: 96 },
    { x: 16, y: 704.4, width: 358, height: 48 },
  ],
};
const meta = { model: 'qwen3.7-flash', reviewedAt: '2026-12-14T10:00:00Z' };
const reading = (region: number, verdict: 'LIKELY_DEFECT' | 'LIKELY_INTENDED' | 'UNCLEAR') => ({
  region,
  change: ` Change in region ${region}. `,
  verdict,
  reason: `Reason ${region}.`,
});

describe('visual diff interpretation (P12-03)', () => {
  it('follows the visual-change rule’s tolerance under the project’s overrides', () => {
    expect(visualChangeTolerance()).toBe(1);
    expect(
      visualChangeTolerance({ 'ui.visual.changed': { options: { maxChangedPercent: 5 } } }),
    ).toBe(5);
    // Options the rule refuses fall back to its default, as when it runs.
    expect(
      visualChangeTolerance({ 'ui.visual.changed': { options: { maxChangedPercent: 500 } } }),
    ).toBe(1);
    expect(visualChangeTolerance({ 'ui.visual.changed': { enabled: false } })).toBeNull();
  });

  it('describes the page and numbers each region’s before and after images', () => {
    const request = visualReviewRequest(subject);
    expect(request.schemaName).toBe('visual_review');
    expect(request.input).toBe(
      [
        'Page /products/linen-shirt on mobile (390×844): 8.3% of pixels changed; the page is 120 px taller than before.',
        'Region 1: images 1 (before) and 2 (after), a 390×96 px area 0 px from the top of the page.',
        'Region 2: images 3 (before) and 4 (after), a 358×48 px area 704 px from the top of the page.',
      ].join('\n'),
    );
    expect(visualReviewRequest({ ...subject, heightChange: 0 }).input.split('\n')[0]).toBe(
      'Page /products/linen-shirt on mobile (390×844): 8.3% of pixels changed.',
    );
    expect(REVIEW_REGIONS).toBeGreaterThanOrEqual(subject.regions.length);
  });

  it('keeps readings of regions it was shown, once each and in their order', () => {
    const review = verifiedVisualReview(
      subject,
      {
        summary: ' A banner was added. ',
        regions: [
          reading(2, 'LIKELY_DEFECT'),
          reading(5, 'LIKELY_DEFECT'),
          reading(0, 'UNCLEAR'),
          reading(1, 'LIKELY_INTENDED'),
          reading(2, 'LIKELY_INTENDED'),
        ],
      },
      meta,
    );
    expect(review).toEqual({
      summary: 'A banner was added.',
      regions: [
        {
          ...subject.regions[0],
          change: 'Change in region 1.',
          verdict: 'LIKELY_INTENDED',
          reason: 'Reason 1.',
        },
        {
          ...subject.regions[1],
          change: 'Change in region 2.',
          verdict: 'LIKELY_DEFECT',
          reason: 'Reason 2.',
        },
      ],
      ...meta,
    });
    expect(
      verifiedVisualReview(subject, { summary: 'x', regions: [reading(3, 'UNCLEAR')] }, meta),
    ).toBeNull();
  });
});
