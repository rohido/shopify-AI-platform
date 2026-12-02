import type {
  FieldMetrics,
  PerformancePage,
  PerformanceSource,
  PerformanceStrategy,
} from '@qa/core';

/** What the performance job measured for an audit (P7-04): pure input for its rules. */
export interface PerformanceAuditInput {
  origin: string;
  strategy: PerformanceStrategy;
  /** Who ran Lighthouse; local lab runs (P7-06) depend on our hardware, so they weigh less. */
  source: PerformanceSource;
  pages: PerformancePage[];
  /** Real-user metrics of the whole origin; null without CrUX data or an API key. */
  originField: FieldMetrics | null;
}
