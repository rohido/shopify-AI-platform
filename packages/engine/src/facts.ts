import type { SecurityFacts, SeoFacts } from '@qa/core';
import {
  documents,
  documentUrl,
  errorCode,
  isIndexablePage,
  primaryPage,
} from './rules/helpers.js';
import { collectCookies, thirdPartyDomains } from './rules/security/content-rules.js';
import type { RuleRunResult } from './runner.js';
import type { AuditPage, CrawlAuditInput } from './types.js';

/**
 * Whether a hosted platform serves the storefront (and so owns its response headers and cookies).
 * Shopify marks hosted storefronts with `x-shopid` / `powered-by: Shopify` and theme globals.
 */
export function detectPlatformHosting(
  pages: readonly AuditPage[],
): CrawlAuditInput['platformHosted'] {
  const home =
    pages.find((page) => page.pageType === 'HOME' && page.meta) ?? pages.find((page) => page.meta);
  const headers = home?.meta?.headers ?? {};
  const shopify =
    headers['x-shopid'] !== undefined ||
    /shopify/i.test(headers['powered-by'] ?? '') ||
    home?.meta?.shopify?.detected === true;
  return shopify ? 'SHOPIFY' : null;
}

export function seoFacts(input: CrawlAuditInput, sitemapUrlCount: number): SeoFacts {
  const docs = documents(input);
  return {
    kind: 'SEO',
    crawledUrls: input.pages.filter((page) => errorCode(page.error) !== 'ROBOTS_DISALLOWED').length,
    htmlPages: docs.length,
    indexablePages: docs.filter(isIndexablePage).length,
    sitemapUrls: sitemapUrlCount,
    robotsFound: input.robots?.found ?? false,
    crawlComplete: input.crawlComplete,
  };
}

/** Header → the rule that judges it, for the dashboard's header matrix. */
const HEADER_RULES: readonly [header: string, ruleId: string][] = [
  ['strict-transport-security', 'sec.headers.hsts'],
  ['content-security-policy', 'sec.headers.csp'],
  ['x-content-type-options', 'sec.headers.x_content_type_options'],
  ['referrer-policy', 'sec.headers.referrer_policy'],
  ['permissions-policy', 'sec.headers.permissions_policy'],
  ['x-frame-options', 'sec.headers.frame_protection'],
];

type HeaderState = SecurityFacts['headers'][number]['state'];

function headerState(result: RuleRunResult, ruleId: string): HeaderState {
  const execution = result.executions.find((candidate) => candidate.rule.id === ruleId);
  if (execution?.status !== 'EXECUTED') {
    return 'NOT_APPLICABLE';
  }
  const findings = result.findings.filter((item) => item.rule.id === ruleId);
  if (findings.length === 0) {
    return 'OK';
  }
  return findings.every((item) => item.severity === 'INFO') ? 'PLATFORM' : 'FAILING';
}

export function securityFacts(input: CrawlAuditInput, result: RuleRunResult): SecurityFacts {
  const page = primaryPage(input);
  const headers = page?.meta?.headers ?? {};
  const https = input.transport?.https ?? null;
  return {
    kind: 'SECURITY',
    platformManaged: input.platformHosted !== null,
    checkedUrl: page ? documentUrl(page) : null,
    https: https && {
      reachable: https.reachable,
      authorized: https.authorized,
      protocol: https.protocol,
      issuer: https.issuer,
      validTo: https.validTo,
      error: https.authorizationError,
    },
    httpRedirect: input.transport?.httpRedirect ?? null,
    headers: HEADER_RULES.map(([name, ruleId]) => ({
      name,
      value: headers[name] ?? null,
      state: headerState(result, ruleId),
    })),
    cookies: [...collectCookies(input).values()].map(({ name, secure, httpOnly, sameSite }) => ({
      name,
      secure,
      httpOnly,
      sameSite,
    })),
    thirdParties: thirdPartyDomains(input),
  };
}
