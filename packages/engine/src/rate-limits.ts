import { RATE_LIMIT_HEADERS } from './login-pages.js';
import { documentUrl } from './rules/helpers.js';
import type { CrawlAuditInput } from './types.js';

/**
 * Rate limiting as this audit's own responses show it (P11-05, D-061): answers of 429 Too Many
 * Requests and limits the site announces in headers. Nothing extra is sent to find out, so a
 * site that limits quietly looks the same as one that doesn't limit at all: an observation for
 * the security results, never a finding.
 */
export interface RateLimitObservation {
  /** Responses of this audit that were 429 Too Many Requests. */
  refused: number;
  /** Rate-limit headers the site sent: each header once, with the first value and where. */
  announced: { name: string; value: string; url: string }[];
}

export function rateLimitObservation(input: CrawlAuditInput): RateLimitObservation {
  const responses = [
    ...input.pages.map((page) => ({
      url: documentUrl(page),
      status: page.status,
      headers: page.meta?.headers ?? {},
    })),
    ...(input.login?.pages ?? []).map((page) => ({
      url: page.finalUrl,
      status: page.status,
      headers: page.headers,
    })),
  ];
  const announced = new Map<string, RateLimitObservation['announced'][number]>();
  for (const response of responses) {
    for (const name of RATE_LIMIT_HEADERS) {
      const value = response.headers[name];
      if (value !== undefined && !announced.has(name)) {
        announced.set(name, { name, value, url: response.url });
      }
    }
  }
  return {
    refused: responses.filter((response) => response.status === 429).length,
    announced: [...announced.values()],
  };
}
