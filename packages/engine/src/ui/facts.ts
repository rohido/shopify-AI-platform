import type { UiFacts } from '@qa/core';
import type { UiAuditInput } from './types.js';

export function uiFacts(input: UiAuditInput, durationMs: number): UiFacts {
  return {
    kind: 'UI',
    pages: new Set(input.captures.map((capture) => capture.pageUrl)).size,
    // Widest first (desktop → mobile), whatever order parallel captures finished in.
    viewports: [
      ...new Map(
        [...input.captures]
          .sort((a, b) => b.viewport.width - a.viewport.width)
          .map((capture) => [capture.viewport.name, capture.viewport.name]),
      ).values(),
    ],
    captures: input.captures.length,
    failedCaptures: input.captures.filter((capture) => capture.layout === null).length,
    durationMs: Math.round(durationMs),
    aiUxReview: input.uxReviews
      ? {
          screens: input.uxReviews.reviews.length,
          withRemarks: input.uxReviews.reviews.filter((review) => review.remarks.length > 0).length,
          unreviewed: input.uxReviews.unreviewed,
        }
      : null,
  };
}
