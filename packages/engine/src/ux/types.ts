/** One UX test result (PRD §4.7) as the UX rules see it. */
export interface UxResult {
  id: string;
  testRunId: string;
  testId: string;
  name: string;
  viewport: string;
  status: 'PASSED' | 'FAILED' | 'SKIPPED' | 'ERRORED';
  preconditions: string;
  pageUrl: string | null;
  target: string | null;
  action: string;
  expected: string;
  actual: string;
  failureReason: string | null;
  durationMs: number;
  hasScreenshot: boolean;
  /** A recording of the failed journey is stored (P9-07). */
  hasVideo?: boolean;
  /** ERRORED because the store's bot protection or rate limiting stopped the audit (P9-08). */
  blocked?: boolean;
  /** SKIPPED because the site has nothing of the kind: an earlier issue with it is over. */
  absent?: boolean;
  details: string[];
  /** What axe-core found (P9-06), on the `a11y.violations` result. */
  accessibility?: UxAccessibility | null;
}

/** axe-core's critical and serious findings over the scanned pages (P9-06). */
export interface UxAccessibility {
  pages: { url: string; viewport: string }[];
  /** Every rule that ran: an issue whose rule ran and wasn't broken again is fixed. */
  rulesRun: string[];
  violations: {
    id: string;
    impact: 'critical' | 'serious';
    help: string;
    helpUrl: string;
    /** WCAG success criteria as axe tags them (`wcag412`). */
    wcag: string[];
    count: number;
    url: string;
    pages: string[];
    /** `summary`: axe's explanation of what is wrong with the element. */
    nodes: { page: string; target: string; html: string; summary: string }[];
  }[];
}

export interface UxAuditInput {
  results: UxResult[];
  now: string;
}
