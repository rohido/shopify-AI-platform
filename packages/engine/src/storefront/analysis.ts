import {
  CATALOG_KINDS,
  type CatalogKind,
  type Severity,
  type StoreMenu,
  type StoreMenuItem,
} from '@qa/core';
import { pathOf, sameUrl } from '../rules/helpers.js';
import type { CatalogRecord, StorefrontAuditInput, StorefrontPage } from './types.js';

/**
 * One pass over the crawl and the admin records (P8-01), shared by every reconciliation rule and
 * the facts so they always agree. Pages are matched to records by the id the page prints
 * (exact) or by the handle in their URL (pages that failed print nothing).
 */

/** Built-in collection routes that have no collection record. */
const VIRTUAL_COLLECTIONS = new Set(['all', 'vendors', 'types']);
/** An optional market or language prefix: `/en`, `/en-us`, `/fr-ca`. */
const MARKET = '(?:/[a-z]{2}(?:-[a-z0-9]{2,4})?)?';
const ROUTES: readonly (readonly [RegExp, CatalogKind])[] = [
  [new RegExp(`^${MARKET}/(?:collections/[^/]+/)?products/([^/]+)/?$`, 'i'), 'PRODUCT'],
  [new RegExp(`^${MARKET}/collections/([^/]+)/?$`, 'i'), 'COLLECTION'],
  [new RegExp(`^${MARKET}/pages/([^/]+)/?$`, 'i'), 'PAGE'],
  [new RegExp(`^${MARKET}/blogs/([^/]+)/([^/]+)/?$`, 'i'), 'ARTICLE'],
];

export const KIND_LABEL: Record<CatalogKind, string> = {
  PRODUCT: 'Product',
  COLLECTION: 'Collection',
  PAGE: 'Page',
  ARTICLE: 'Article',
};

const decoded = (segment: string): string => {
  try {
    return decodeURIComponent(segment).toLowerCase();
  } catch {
    return segment.toLowerCase();
  }
};

const handleKey = (kind: CatalogKind, handle: string, blogHandle: string | null): string =>
  `${kind}:${blogHandle ?? ''}:${handle.toLowerCase()}`;

/** The record a storefront path names by handle, as a lookup key; null for other paths. */
export function handleKeyOfPath(pathname: string): { kind: CatalogKind; key: string } | null {
  for (const [pattern, kind] of ROUTES) {
    const match = pattern.exec(pathname);
    if (!match) {
      continue;
    }
    if (kind === 'ARTICLE') {
      const blog = decoded(match[1] ?? '');
      return { kind, key: handleKey(kind, decoded(match[2] ?? ''), blog) };
    }
    const handle = decoded(match[1] ?? '');
    if (kind === 'COLLECTION' && VIRTUAL_COLLECTIONS.has(handle)) {
      return null;
    }
    return { kind, key: handleKey(kind, handle, null) };
  }
  return null;
}

export interface MenuEntry {
  menu: StoreMenu;
  item: StoreMenuItem;
  /** "Featured › Old favourite": where the item sits in its menu. */
  path: string;
  /** Absolute URL of a store page, null for items without one or pointing to other sites. */
  storeUrl: string | null;
}

export interface MenuTargetProblem {
  severity: Severity;
  findingType: 'DEFECT' | 'WARNING';
  text: string;
}

export interface MenuVerdict {
  entry: MenuEntry;
  target: CatalogRecord | null;
  /** The item points at a record (by id or by a store URL), so its target could be judged. */
  targetJudged: boolean;
  problem: MenuTargetProblem | null;
  /** Status of the item's store URL in this crawl; null when it wasn't crawled. */
  status: number | null;
}

export interface Analysis {
  byExternalId: ReadonlyMap<string, CatalogRecord>;
  /** Live records whose URL was crawled, with each URL's problem (null when it opened fine). */
  live: ReadonlyMap<
    string,
    { record: CatalogRecord; urls: { url: string; problem: string | null }[] }
  >;
  /** Records a crawled page rendered (2xx, matched by the id the page prints). */
  served: ReadonlyMap<string, { record: CatalogRecord; urls: string[] }>;
  /** Hidden records the crawl came across (by URL or by the page's own id). */
  hiddenSeen: ReadonlySet<string>;
  /** Hidden records that crawled pages link to, with the linking pages. */
  hiddenLinks: ReadonlyMap<
    string,
    { record: CatalogRecord; sources: { url: string; text: string | null }[] }
  >;
  /** Live collections whose crawled first page lists no product although some can be bought. */
  emptyGrids: { record: CatalogRecord; url: string }[];
  gridsChecked: ReadonlySet<string>;
  menu: MenuVerdict[];
}

const isOk = (page: StorefrontPage) => page.status !== null && page.status < 300;
/** A link on at least half of the crawled pages (of at least four) is navigation, not content. */
const SITE_WIDE_MIN_PAGES = 4;
const SITE_WIDE_SHARE = 0.5;
const isRecordKind = (kind: string): kind is CatalogKind =>
  (CATALOG_KINDS as readonly string[]).includes(kind);

const cache = new WeakMap<StorefrontAuditInput, Analysis>();

export function analyse(input: StorefrontAuditInput): Analysis {
  const cached = cache.get(input);
  if (cached) {
    return cached;
  }
  const result = compute(input);
  cache.set(input, result);
  return result;
}

function compute(input: StorefrontAuditInput): Analysis {
  const hosts = new Set(input.siteHosts.map((host) => host.toLowerCase()));
  const byExternalId = new Map(input.records.map((record) => [record.externalId, record]));
  const byHandle = new Map(
    input.records.map((record) => [
      handleKey(record.kind, record.handle, record.blogHandle),
      record,
    ]),
  );
  const byStorefrontId = new Map(
    input.records.flatMap((record) =>
      record.storefrontId ? [[`${record.kind}:${record.storefrontId}`, record] as const] : [],
    ),
  );
  const parse = (url: string): URL | null => {
    try {
      return new URL(url, input.origin);
    } catch {
      return null;
    }
  };
  const storeUrl = (url: string): URL | null => {
    const parsed = parse(url);
    return parsed && hosts.has(parsed.hostname.toLowerCase()) ? parsed : null;
  };
  const recordAt = (url: string): CatalogRecord | null => {
    const parsed = storeUrl(url);
    const ref = parsed ? handleKeyOfPath(parsed.pathname) : null;
    return ref ? (byHandle.get(ref.key) ?? null) : null;
  };
  const servedBy = (page: StorefrontPage): CatalogRecord | null =>
    page.resource
      ? (byStorefrontId.get(`${page.resource.kind}:${page.resource.storefrontId}`) ?? null)
      : null;
  // Keyed by path: the crawl may have settled on another store host (www, https) than the origin.
  const pathKey = (url: string): string | null => {
    const parsed = storeUrl(url);
    return parsed ? `${parsed.pathname.replace(/(.)\/$/, '$1')}${parsed.search}` : null;
  };
  const pageAt = new Map<string, StorefrontPage>();
  for (const page of input.pages) {
    for (const url of [page.url, page.finalUrl]) {
      const key = url ? pathKey(url) : null;
      if (key && !pageAt.has(key)) {
        pageAt.set(key, page);
      }
    }
  }
  const crawledAt = (url: string): StorefrontPage | null => {
    const key = pathKey(url);
    return key ? (pageAt.get(key) ?? null) : null;
  };

  const live = new Map<
    string,
    { record: CatalogRecord; urls: { url: string; problem: string | null }[] }
  >();
  const served = new Map<string, { record: CatalogRecord; urls: string[] }>();
  const hiddenSeen = new Set<string>();
  for (const page of input.pages) {
    const shown = isOk(page) ? servedBy(page) : null;
    if (shown) {
      const entry = served.get(shown.externalId) ?? { record: shown, urls: [] };
      entry.urls.push(page.finalUrl ?? page.url);
      served.set(shown.externalId, entry);
      if (shown.hiddenBecause) {
        hiddenSeen.add(shown.externalId);
      }
    }
    const named = recordAt(page.url);
    if (!named) {
      continue;
    }
    if (named.hiddenBecause) {
      hiddenSeen.add(named.externalId);
      continue;
    }
    const problem = liveProblem(page, named, shown, recordAt);
    if (problem === undefined) {
      continue;
    }
    const entry = live.get(named.externalId) ?? { record: named, urls: [] };
    entry.urls.push({ url: page.url, problem });
    live.set(named.externalId, entry);
  }

  const menu = menuVerdicts(input, byExternalId, recordAt, storeUrl, crawledAt);
  const menuTargets = new Set(
    menu.flatMap((verdict) => (verdict.target ? [verdict.target.externalId] : [])),
  );

  const hiddenLinks = new Map<
    string,
    { record: CatalogRecord; sources: { url: string; text: string | null }[] }
  >();
  for (const page of input.pages.filter(isOk)) {
    for (const link of page.links) {
      const target = recordAt(link.url);
      // Hidden targets behind a menu item are reported once, as the menu problem.
      if (!target?.hiddenBecause || menuTargets.has(target.externalId)) {
        continue;
      }
      if (served.has(target.externalId)) {
        continue; // It opens after all (reported as reachable instead).
      }
      const entry = hiddenLinks.get(target.externalId) ?? { record: target, sources: [] };
      const source = page.finalUrl ?? page.url;
      if (!entry.sources.some((existing) => existing.url === source)) {
        entry.sources.push({ url: source, text: link.text });
      }
      hiddenLinks.set(target.externalId, entry);
    }
  }

  // Links on most pages (header menus, footers) say nothing about one page's own content.
  const okPages = input.pages.filter(isOk);
  const linkedFrom = new Map<string, number>();
  for (const page of okPages) {
    const keys = new Set(page.links.flatMap((link) => pathKey(link.url) ?? []));
    for (const key of keys) {
      linkedFrom.set(key, (linkedFrom.get(key) ?? 0) + 1);
    }
  }
  const siteWide = (url: string): boolean => {
    const key = pathKey(url);
    return (
      okPages.length >= SITE_WIDE_MIN_PAGES &&
      key !== null &&
      (linkedFrom.get(key) ?? 0) >= okPages.length * SITE_WIDE_SHARE
    );
  };

  const emptyGrids: { record: CatalogRecord; url: string }[] = [];
  const gridsChecked = new Set<string>();
  for (const page of okPages) {
    const collection = servedBy(page);
    const shownAt = page.finalUrl ?? page.url;
    // Only the plain first page: later pages, filters and sorting may rightly list nothing.
    if (
      collection?.kind !== 'COLLECTION' ||
      collection.hiddenBecause ||
      parse(shownAt)?.search !== '' ||
      (collection.purchasableProducts ?? 0) === 0
    ) {
      continue;
    }
    gridsChecked.add(collection.externalId);
    const listsProducts = page.links.some(
      (link) => !siteWide(link.url) && recordKindAt(link.url, storeUrl) === 'PRODUCT',
    );
    if (!listsProducts && !emptyGrids.some((grid) => grid.record === collection)) {
      emptyGrids.push({ record: collection, url: shownAt });
    }
  }

  return { byExternalId, live, served, hiddenSeen, hiddenLinks, emptyGrids, gridsChecked, menu };
}

function recordKindAt(url: string, storeUrl: (url: string) => URL | null): CatalogKind | null {
  const parsed = storeUrl(url);
  return parsed ? (handleKeyOfPath(parsed.pathname)?.kind ?? null) : null;
}

/**
 * Why a live record's crawled URL failed shoppers; null when it opened as that record, undefined
 * when the crawl can't tell (fetch error, password page).
 */
function liveProblem(
  page: StorefrontPage,
  record: CatalogRecord,
  shown: CatalogRecord | null,
  recordAt: (url: string) => CatalogRecord | null,
): string | null | undefined {
  if (page.status === null) {
    return undefined;
  }
  if (page.status >= 400) {
    return `HTTP ${page.status}`;
  }
  if (!page.finalUrl || sameUrl(page.finalUrl, page.url)) {
    return null;
  }
  const landed = shown ?? recordAt(page.finalUrl);
  if (landed?.externalId === record.externalId) {
    return null; // e.g. a market redirect to the same record.
  }
  if (/^\/password\/?(\?|$)/.test(pathOf(page.finalUrl))) {
    return undefined; // A locked storefront is discovery's finding, not this record's.
  }
  return `redirects to ${pathOf(page.finalUrl)}`;
}

function flatten(menu: StoreMenu, storeUrl: (url: string) => URL | null): MenuEntry[] {
  const entries: MenuEntry[] = [];
  const walk = (items: readonly StoreMenuItem[], trail: readonly string[]) => {
    for (const item of items) {
      const path = [...trail, item.title];
      entries.push({
        menu,
        item,
        path: path.join(' › '),
        storeUrl: item.url ? (storeUrl(item.url)?.href ?? null) : null,
      });
      walk(item.items, path);
    }
  };
  walk(menu.items, []);
  return entries;
}

function menuVerdicts(
  input: StorefrontAuditInput,
  byExternalId: ReadonlyMap<string, CatalogRecord>,
  recordAt: (url: string) => CatalogRecord | null,
  storeUrl: (url: string) => URL | null,
  crawledAt: (url: string) => StorefrontPage | null,
): MenuVerdict[] {
  return input.menus.flatMap((menu) =>
    flatten(menu, storeUrl).map((entry): MenuVerdict => {
      const { item } = entry;
      const linksRecord = isRecordKind(item.kind) && item.resourceExternalId !== null;
      const target = linksRecord
        ? (byExternalId.get(item.resourceExternalId ?? '') ?? null)
        : entry.storeUrl
          ? recordAt(entry.storeUrl)
          : null;
      const status = entry.storeUrl ? (crawledAt(entry.storeUrl)?.status ?? null) : null;
      return {
        entry,
        target,
        targetJudged: linksRecord || target !== null,
        problem: targetProblem(item, target, linksRecord),
        status,
      };
    }),
  );
}

function targetProblem(
  item: StoreMenuItem,
  target: CatalogRecord | null,
  linksRecord: boolean,
): MenuTargetProblem | null {
  if (linksRecord && !target) {
    const kind = isRecordKind(item.kind) ? KIND_LABEL[item.kind] : 'Record';
    return { severity: 'HIGH', findingType: 'DEFECT', text: `${kind} no longer exists` };
  }
  if (!target) {
    return null;
  }
  const label = `${KIND_LABEL[target.kind]} “${target.title}”`;
  if (target.hiddenBecause) {
    return { severity: 'HIGH', findingType: 'DEFECT', text: `${label}: ${target.hiddenBecause}` };
  }
  if (target.kind === 'COLLECTION' && target.liveProducts === 0) {
    return { severity: 'MEDIUM', findingType: 'WARNING', text: `${label} has no live products` };
  }
  return null;
}
