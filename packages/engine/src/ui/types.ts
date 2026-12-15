import type { LayoutFacts, PageType, VisualReview } from '@qa/core';

/** One sampled page rendered at one viewport (P5-02/P5-03). */
export interface UiCapture {
  id: string;
  testRunId: string;
  pageUrl: string;
  pageType: PageType;
  viewport: { name: string; width: number; height: number };
  /** Null when the page could not be rendered (see `error`). */
  layout: LayoutFacts | null;
  error: string | null;
  /** Stored screenshot size in CSS px, when one was taken. */
  screenshot: { width: number; height: number } | null;
  /** Comparison with the accepted baseline; null when this capture is (or set) the baseline. */
  visual: {
    baselineCaptureId: string;
    baselineTestRunId: string;
    changedRatio: number;
    /** The AI's reading of the change (P12-03), when the audit asked for one. */
    review?: VisualReview | null;
  } | null;
}

/** Input of the UI Basic rules: every capture of one audit. */
export interface UiAuditInput {
  captures: UiCapture[];
  now: string;
}
