import type { PageSnapshotMetadata, SecurityFacts, SecurityScanLevel, SeoFacts } from '@qa/core';
import { rateLimitObservation } from './rate-limits.js';
import {
  documents,
  documentUrl,
  errorCode,
  groupBy,
  isIndexablePage,
  primaryPage,
} from './rules/helpers.js';
import {
  collectCookies,
  type ThirdPartyDomain,
  thirdPartyDomains,
} from './rules/security/content-rules.js';
import { corsResponses } from './rules/security/cors-rules.js';
import { framingProblem } from './rules/security/frame-protection.js';
import { ownLoginPages } from './rules/security/login-rules.js';
import { pageTexts } from './rules/seo/content-rules.js';
import type { RuleRunResult } from './runner.js';
import { suspicionOf } from './third-parties.js';
import type { AuditPage, CrawlAuditInput } from './types.js';

/**
 * The hosted platform that served a page (and so owns its response headers and cookies). Shopify
 * marks hosted storefronts with `x-shopid` / `powered-by: Shopify` and theme globals.
 */
export function platformOf(
  meta: Partial<Pick<PageSnapshotMetadata, 'headers' | 'shopify'>> | null | undefined,
): CrawlAuditInput['platformHosted'] {
  const headers = meta?.headers ?? {};
  const shopify =
    headers['x-shopid'] !== undefined ||
    /shopify/i.test(headers['powered-by'] ?? '') ||
    meta?.shopify?.detected === true;
  return shopify ? 'SHOPIFY' : null;
}

/** The platform behind a site, by its home page. */
export function detectPlatformHosting(
  pages: readonly AuditPage[],
): CrawlAuditInput['platformHosted'] {
  const home =
    pages.find((page) => page.pageType === 'HOME' && page.meta) ?? pages.find((page) => page.meta);
  return platformOf(home?.meta);
}

export function seoFacts(
  input: CrawlAuditInput,
  sitemapUrlCount: number,
  result?: RuleRunResult,
): SeoFacts {
  const docs = documents(input);
  const structuredData = structuredDataFacts(docs.filter(isIndexablePage), input.store != null);
  const content = contentFacts(input, result);
  return {
    kind: 'SEO',
    crawledUrls: input.pages.filter((page) => errorCode(page.error) !== 'ROBOTS_DISALLOWED').length,
    htmlPages: docs.length,
    indexablePages: docs.filter(isIndexablePage).length,
    sitemapUrls: sitemapUrlCount,
    robotsFound: input.robots?.found ?? false,
    crawlComplete: input.crawlComplete,
    ...(structuredData ? { structuredData } : {}),
    ...(content ? { content } : {}),
  };
}

/** Own-text size per template and duplicate clusters, from the content rules' results. */
function contentFacts(input: CrawlAuditInput, result?: RuleRunResult): SeoFacts['content'] {
  const texts = pageTexts(input);
  if (texts.length === 0) {
    return undefined;
  }
  const findingsOf = (ruleId: string) =>
    result?.findings.filter((item) => item.rule.id === ruleId) ?? [];
  const thinUrls = new Set(findingsOf('seo.content.thin').map((item) => item.finding.entityKey));
  const median = (values: number[]): number => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1
      ? (sorted[middle] ?? 0)
      : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
  };
  return {
    templates: [...groupBy(texts, (text) => text.pageType)]
      .map(([pageType, group]) => ({
        pageType,
        pages: group.length,
        medianOwnWords: median(group.map((text) => text.uniqueWords)),
        thin: group.filter((text) => thinUrls.has(text.url)).length,
      }))
      .sort((a, b) => b.pages - a.pages || a.pageType.localeCompare(b.pageType)),
    duplicateClusters: findingsOf('seo.content.duplicate').length,
    nearDuplicateClusters: findingsOf('seo.content.near_duplicate').length,
  };
}

/** Coverage of schema.org types across indexable pages; undefined for pre-P7 snapshots. */
function structuredDataFacts(
  pages: AuditPage[],
  storeCrossCheck: boolean,
): SeoFacts['structuredData'] {
  const captured = pages.flatMap((page) =>
    page.meta?.structuredData ? [{ page, data: page.meta.structuredData }] : [],
  );
  if (captured.length === 0) {
    return undefined;
  }
  const typeCounts = new Map<string, number>();
  for (const { data } of captured) {
    for (const type of new Set(data.blocks.flatMap((block) => block.types))) {
      typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
    }
  }
  const productPages = captured.filter(({ page }) => page.pageType === 'PRODUCT');
  const byTemplate = new Map<string, { pages: number; withData: number; types: Set<string> }>();
  for (const { page, data } of captured) {
    const entry = byTemplate.get(page.pageType) ?? { pages: 0, withData: 0, types: new Set() };
    entry.pages += 1;
    if (data.blocks.length > 0) {
      entry.withData += 1;
    }
    for (const block of data.blocks) {
      for (const type of block.types) {
        entry.types.add(type);
      }
    }
    byTemplate.set(page.pageType, entry);
  }
  return {
    pagesWithData: captured.filter(({ data }) => data.blocks.length > 0).length,
    invalidBlocks: captured.reduce(
      (sum, { data }) => sum + data.blocks.filter((block) => block.error !== null).length,
      0,
    ),
    types: [...typeCounts]
      .map(([type, count]) => ({ type, pages: count }))
      .sort((a, b) => b.pages - a.pages || a.type.localeCompare(b.type))
      .slice(0, 12),
    productPages: productPages.length,
    productPagesWithSchema: productPages.filter(({ data }) => data.products.length > 0).length,
    templates: [...byTemplate]
      .map(([pageType, entry]) => ({
        pageType,
        pages: entry.pages,
        withData: entry.withData,
        types: [...entry.types].sort(),
      }))
      .sort((a, b) => b.pages - a.pages || a.pageType.localeCompare(b.pageType)),
    storeCrossCheck,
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

export function securityFacts(
  input: CrawlAuditInput,
  result: RuleRunResult,
  scanLevel: SecurityScanLevel,
): SecurityFacts {
  const page = primaryPage(input);
  const headers = page?.meta?.headers ?? {};
  const https = input.transport?.https ?? null;
  return {
    kind: 'SECURITY',
    scanLevel,
    scripts: input.scripts
      ? {
          scanned: input.scripts.scanned.length,
          sourceMaps: input.scripts.scanned.filter((script) => script.sourceMap).length,
          skipped: input.scripts.skipped.length,
        }
      : null,
    files: input.files
      ? { probed: input.files.probed.length, exposed: input.files.exposed.length }
      : null,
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
    thirdParties: thirdPartyDomains(input).map((domain) => thirdPartyFact(domain, input)),
    login: loginFact(input),
    cors: corsFact(input),
    rateLimits: rateLimitObservation(input),
  };
}

/** The login pages read at the STANDARD level (P11-05); null when none were read. */
function loginFact(input: CrawlAuditInput): SecurityFacts['login'] {
  const scan = input.login;
  if (!scan) {
    return null;
  }
  return {
    candidates: scan.candidates.length,
    pages: ownLoginPages(input).map((page) => ({
      url: page.finalUrl,
      framable: framingProblem(page.headers) !== null,
    })),
    offSite: [...new Set(scan.pages.flatMap((page) => (page.offSite ? [page.offSite] : [])))],
  };
}

const MAX_CORS_ORIGINS = 10;

/** Which origins the site's own responses let read them (P11-05). */
function corsFact(input: CrawlAuditInput): NonNullable<SecurityFacts['cors']> {
  const responses = corsResponses(input);
  return {
    responses: responses.length,
    origins: [...new Set(responses.map((response) => response.allowOrigin.trim()))].slice(
      0,
      MAX_CORS_ORIGINS,
    ),
    credentials: responses.some((response) => response.credentials),
  };
}

/** A third-party domain as the security dashboard lists it (P11-04, D-060). */
function thirdPartyFact(
  domain: ThirdPartyDomain,
  input: CrawlAuditInput,
): SecurityFacts['thirdParties'][number] {
  const context = input.thirdParty ?? null;
  const known = context?.known ?? null;
  const stranger = domain.owner === 'THIRD_PARTY';
  const sizes = domain.scriptUrls.flatMap((url) => {
    const size = context?.scriptBytes[url];
    return size === undefined ? [] : [size];
  });
  return {
    host: domain.host,
    owner: domain.owner,
    types: domain.types,
    urls: domain.urls,
    pages: domain.pages,
    category: domain.category,
    vendor: domain.vendor,
    firstSeen: known?.[domain.host] ?? null,
    isNew: known !== null && stranger && known[domain.host] === undefined,
    suspicious: stranger
      ? (suspicionOf(domain.host, context?.blocklist ?? null)?.reasons ?? [])
      : [],
    bytes: sizes.length > 0 ? sizes.reduce((total, size) => total + size, 0) : null,
  };
}
