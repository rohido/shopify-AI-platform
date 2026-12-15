import type {
  DesignComparison,
  LayoutFacts,
  PageAppearance,
  PageType,
  VisualReview,
} from '@qa/core';
import type { UxRemark } from '../ai/ux-review.js';
import type { DesignFacts } from '../design/compare.js';
import type { DesignTokens } from '../design/tokens.js';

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
  /** How its texts, boxes and pictures look; read when the audit compares with a design. */
  appearance?: PageAppearance | null;
  /** The page next to its reference design (P10-03); null when it has none. */
  design?: UiDesign | null;
}

/** A capture's reference design, and how far the page could be compared with it. */
export interface UiDesign {
  /** As stored and shown: judged with the project's tolerances. */
  comparison: DesignComparison;
  /** What the rules judge; null for a screenshot, which only has pixels, and when it failed. */
  facts: DesignFacts | null;
}

/** Input of the UI Basic rules: every capture of one audit. */
export interface UiAuditInput {
  captures: UiCapture[];
  now: string;
  /** The AI UX review (P12-03, D-071); null or absent when this audit didn't ask for one. */
  uxReviews?: UxReviews | null;
  /** The project's designs (P10-03); null or absent when this audit doesn't compare with them. */
  design?: {
    /** Palette and type scale of the design files in use; null when the project has none. */
    tokens: DesignTokens | null;
  } | null;
}

/** The AI UX review of one audit: the screens it read, and those it didn't by reason. */
export interface UxReviews {
  reviews: { captureId: string; remarks: UxRemark[]; model: string; cached: boolean }[];
  unreviewed: { reason: string; count: number }[];
}
