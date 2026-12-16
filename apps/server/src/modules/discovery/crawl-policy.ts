import type { AuditConfiguration, VerificationStatus } from '@qa/core';
import type { AppConfig } from '../../common/config/app-config.js';

/** Crawl limits for sites whose owner hasn't proven control (DECISIONS D-002). */
export const UNVERIFIED_MAX_PAGES = 50;

export interface CrawlPolicy {
  maxPages: number;
  maxDepth: number;
  concurrency: number;
  minDelayMs: number;
  timeLimitMs: number;
  respectRobots: boolean;
}

/**
 * Server-side limits win over whatever the run requested: unverified domains get a small, slow,
 * robots-respecting crawl; verified domains get the configured limits.
 */
export function crawlPolicyFor(
  verification: VerificationStatus,
  configuration: AuditConfiguration,
  time: AppConfig['crawlTime'],
): CrawlPolicy {
  const verified = verification === 'VERIFIED';
  const maxPages = verified
    ? configuration.maxPages
    : Math.min(configuration.maxPages, UNVERIFIED_MAX_PAGES);
  return {
    maxPages,
    maxDepth: configuration.maxDepth,
    concurrency: verified ? 3 : 2,
    minDelayMs: verified ? 0 : 250,
    timeLimitMs: time.baseMs + maxPages * time.perPageMs,
    respectRobots: true,
  };
}
