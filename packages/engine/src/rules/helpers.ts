import { createHash } from 'node:crypto';
import type { EvidenceItem, PageType } from '@qa/core';
import type { AuditPage, CrawlAuditInput } from '../types.js';

export const shortHash = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 16);

export const normalizeText = (value: string): string =>
  value.trim().replace(/\s+/g, ' ').toLowerCase();

const withoutTrailingSlash = (url: string): string => (url.endsWith('/') ? url.slice(0, -1) : url);

export const sameUrl = (a: string, b: string): boolean =>
  withoutTrailingSlash(a) === withoutTrailingSlash(b);

/** URL the page's content was actually served from. */
export const documentUrl = (page: AuditPage): string => page.finalUrl ?? page.url;

export const wasRedirected = (page: AuditPage): boolean => (page.meta?.redirects.length ?? 0) > 0;

/** A successfully fetched internal HTML page whose content was parsed. */
export function isHtmlPage(page: AuditPage): boolean {
  return (
    page.parsed &&
    page.meta !== null &&
    page.status !== null &&
    page.status >= 200 &&
    page.status < 300
  );
}

const documentCache = new WeakMap<CrawlAuditInput, AuditPage[]>();

/**
 * One entry per HTML document. A redirecting URL carries its target's content, so it collapses
 * into the target (keyed by final URL) instead of duplicating every content finding.
 */
export function documents(input: CrawlAuditInput): AuditPage[] {
  const cached = documentCache.get(input);
  if (cached) {
    return cached;
  }
  const byUrl = new Map<string, AuditPage>();
  for (const page of input.pages) {
    if (!isHtmlPage(page)) {
      continue;
    }
    const key = documentUrl(page);
    const existing = byUrl.get(key);
    if (!existing || (wasRedirected(existing) && !wasRedirected(page))) {
      byUrl.set(key, page);
    }
  }
  const docs = [...byUrl.values()];
  documentCache.set(input, docs);
  return docs;
}

export function hasNoindex(page: AuditPage): boolean {
  return (
    /noindex/i.test(page.meta?.metaRobots ?? '') ||
    /noindex/i.test(page.meta?.headers['x-robots-tag'] ?? '')
  );
}

export function canonicalOf(page: AuditPage): string | null {
  return page.meta?.canonicals[0] ?? null;
}

export function isCanonicalSelf(page: AuditPage): boolean {
  const canonical = canonicalOf(page);
  return canonical === null || sameUrl(canonical, documentUrl(page));
}

/** Documents search engines are asked to index as themselves. */
export function isIndexablePage(page: AuditPage): boolean {
  return !hasNoindex(page) && isCanonicalSelf(page);
}

/** Utility templates where content-oriented SEO checks don't apply. */
const UTILITY_TYPES: ReadonlySet<PageType> = new Set(['CART', 'SEARCH', 'ACCOUNT', 'PASSWORD']);

export function isContentPage(page: AuditPage): boolean {
  return !UTILITY_TYPES.has(page.pageType);
}

/** “1 product”, “3 products”. */
export const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`;

export function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k);
    if (list) {
      list.push(item);
    } else {
      groups.set(k, [item]);
    }
  }
  return groups;
}

/**
 * Groups of two or more items connected by `linked` pairs (A~B and B~C put A, B and C together),
 * in input order. Compares every pair: callers keep the item lists small (one bucket at a time).
 */
export function linkedGroups<T>(items: readonly T[], linked: (a: T, b: T) => boolean): T[][] {
  const parent = items.map((_, index) => index);
  const root = (index: number): number => {
    let current = index;
    while (parent[current] !== current) {
      current = parent[current] ?? current;
    }
    return current;
  };
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (root(i) !== root(j) && linked(items[i] as T, items[j] as T)) {
        parent[root(j)] = root(i);
      }
    }
  }
  const groups = new Map<number, T[]>();
  items.forEach((item, index) => {
    const group = groups.get(root(index)) ?? [];
    group.push(item);
    groups.set(root(index), group);
  });
  return [...groups.values()].filter((group) => group.length > 1);
}

export const pageEvidence = (page: AuditPage): EvidenceItem => ({
  kind: 'url',
  label: 'Page',
  url: documentUrl(page),
});

export function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

const withoutSlash = (url: string): string => (url.endsWith('/') ? url.slice(0, -1) : url);

/** Memoizes a per-input index so lookups stay O(1) on large crawls. */
function memoized<T>(build: (input: CrawlAuditInput) => T): (input: CrawlAuditInput) => T {
  const cache = new WeakMap<CrawlAuditInput, T>();
  return (input) => {
    let value = cache.get(input);
    if (value === undefined) {
      value = build(input);
      cache.set(input, value);
    }
    return value;
  };
}

/** Link target → documents linking to it. */
const inboundLinks = memoized((input) => {
  const index = new Map<string, Set<string>>();
  for (const page of input.pages) {
    for (const link of page.links) {
      const sources = index.get(link.href) ?? new Set<string>();
      sources.add(documentUrl(page));
      index.set(link.href, sources);
    }
  }
  return index;
});

/** Canonical URL (trailing slash ignored) → documents declaring it, excluding self-references. */
const canonicalDeclarations = memoized((input) => {
  const index = new Map<string, string[]>();
  for (const page of documents(input)) {
    const canonical = canonicalOf(page);
    if (canonical && !sameUrl(canonical, documentUrl(page))) {
      const key = withoutSlash(canonical);
      index.set(key, [...(index.get(key) ?? []), documentUrl(page)]);
    }
  }
  return index;
});

/** Crawled pages linking to `url` (for "where is this linked from" evidence). */
export function linkingPages(input: CrawlAuditInput, url: string): string[] {
  return [...(inboundLinks(input).get(url) ?? [])];
}

/** Pages declaring `url` as their canonical (a broken canonical target is often unlinked). */
export function canonicalReferrers(input: CrawlAuditInput, url: string): string[] {
  return canonicalDeclarations(input).get(withoutSlash(url)) ?? [];
}

/**
 * Reached only because pages declare it canonical (no links, not in the sitemap): problems with it
 * are reported once per declaring page by the canonical checks, not again as a broken URL.
 */
export function isOnlyCanonicalTarget(input: CrawlAuditInput, page: AuditPage): boolean {
  return (
    !page.inSitemap &&
    linkingPages(input, page.url).length === 0 &&
    canonicalReferrers(input, page.url).length > 0
  );
}

/** The document whose response headers represent the site (home page first). */
export function primaryPage(input: CrawlAuditInput): AuditPage | undefined {
  const docs = documents(input);
  return docs.find((page) => page.pageType === 'HOME') ?? docs[0];
}

export function isHttps(url: string): boolean {
  return url.startsWith('https://');
}

/** `CODE` part of a stored `CODE: message` fetch error. */
export function errorCode(error: string | null): string | null {
  if (!error) {
    return null;
  }
  const separator = error.indexOf(':');
  return separator === -1 ? error : error.slice(0, separator);
}
