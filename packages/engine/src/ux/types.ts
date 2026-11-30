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
  details: string[];
}

export interface UxAuditInput {
  results: UxResult[];
  now: string;
}
