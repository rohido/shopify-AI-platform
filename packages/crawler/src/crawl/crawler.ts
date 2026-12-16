import type { DiscoverySource } from '@qa/core';
import { classifyPage, type PageClassification } from '../html/classify.js';
import { extractPage, type PageExtract } from '../html/extract.js';
import type { CookieJar } from '../net/cookie-jar.js';
import {
  FetchBlockedError,
  FetchNetworkError,
  type FetchResult,
  type SafeFetcher,
} from '../net/safe-fetch.js';
import { loadRobots, type RobotsInfo } from '../robots.js';
import { loadSitemaps, type SitemapResult } from '../sitemaps.js';
import {
  crawlKey,
  isInternalUrl,
  isSignInUrl,
  normalizeUrl,
  siteHostsFor,
} from '../url/normalize.js';

export interface CrawlOptions {
  startUrl: string;
  maxPages: number;
  maxDepth: number;
  concurrency: number;
  /** Minimum gap between request starts (politeness); robots crawl-delay can raise it. */
  minDelayMs: number;
  respectRobots: boolean;
  userAgent: string;
  cookieJar?: CookieJar;
  /**
   * How long the crawl may take, robots.txt and sitemaps included. After that it ends with the pages
   * it has: a store that answers slowly, or never, must not hold an audit up for hours.
   */
  timeLimitMs: number;
  /** Polled between pages; return true to stop the crawl (run cancelled). */
  shouldStop?: () => Promise<boolean>;
}

export interface CrawledPage {
  url: string;
  depth: number;
  discoveredVia: DiscoverySource;
  inSitemap: boolean;
  /** null when the request never produced a response (blocked, DNS, timeout, robots). */
  response:
    | (Pick<
        FetchResult,
        'url' | 'status' | 'headers' | 'redirects' | 'redirectError' | 'contentType' | 'timing'
      > & {
        bytes: number;
        truncated: boolean;
        /** Set-Cookie headers with values redacted: `name=[redacted]; Secure; HttpOnly`. */
        cookies: string[];
      })
    | null;
  html: string | null;
  extract: PageExtract | null;
  classification: PageClassification;
  error: { code: string; message: string } | null;
  robotsBlocked: boolean;
}

export interface CrawlStats {
  discovered: number;
  crawled: number;
  failed: number;
  robotsBlocked: number;
}

export interface CrawlHooks {
  onPage(page: CrawledPage): Promise<void>;
  onProgress?(stats: CrawlStats): void;
}

export interface CrawlSummary extends CrawlStats {
  /** `UNANSWERED`: everything was asked for, but the store didn't answer for some of it. */
  stoppedBecause: 'COMPLETED' | 'MAX_PAGES' | 'TIME_LIMIT' | 'UNANSWERED' | 'CANCELLED';
  /** Pages it was too busy or too broken to answer for; counted in `failed`, too. */
  unanswered: number;
  robots: Pick<RobotsInfo, 'url' | 'status' | 'found' | 'sitemaps' | 'crawlDelaySeconds'> & {
    /** Whether robots.txt lets crawlers reach key storefront paths. */
    importantPaths: { path: string; allowed: boolean }[];
  };
  sitemaps: SitemapResult['files'];
  sitemapUrlCount: number;
  durationMs: number;
}

interface QueueItem {
  url: string;
  depth: number;
  via: DiscoverySource;
}

const MAX_CRAWL_DELAY_MS = 5_000;

/** Sample URLs whose robots.txt access matters for SEO on Shopify stores. */
const IMPORTANT_PATHS = [
  '/',
  '/collections/all',
  '/products/example',
  '/blogs/news',
  '/pages/about',
];

/** Cookie values may be session secrets: keep the name and attributes only. */
export function redactCookieValue(setCookie: string): string {
  const [pair = '', ...attributes] = setCookie.split(';');
  const name = pair.split('=')[0]?.trim() ?? '';
  return [`${name}=[redacted]`, ...attributes.map((attribute) => attribute.trim())].join('; ');
}

function isHtml(contentType: string | null): boolean {
  return contentType !== null && /text\/html|application\/xhtml\+xml/i.test(contentType);
}

/**
 * Polite breadth-first crawl of one site. Pages found by links are crawled first (depth order),
 * then pages that only appear in the sitemap. Each page is handed to `onPage` as soon as it is
 * crawled, so callers persist incrementally and memory stays flat.
 */
export async function crawlSite(
  fetcher: SafeFetcher,
  options: CrawlOptions,
  hooks: CrawlHooks,
): Promise<CrawlSummary> {
  const started = Date.now();
  const startUrl = normalizeUrl(options.startUrl);
  if (!startUrl) {
    throw new Error(`Invalid start URL: ${options.startUrl}`);
  }
  const origin = new URL(startUrl).origin;
  const siteHosts = siteHostsFor(startUrl);
  const timeUp = AbortSignal.timeout(options.timeLimitMs);
  const request = {
    ...(options.cookieJar ? { cookieJar: options.cookieJar } : {}),
    signal: timeUp,
  };

  const robots = await loadRobots(fetcher, origin, options.userAgent, request);
  const sitemapSeeds =
    robots.sitemaps.length > 0 ? robots.sitemaps : [new URL('/sitemap.xml', origin).href];
  const sitemaps = await loadSitemaps(fetcher, sitemapSeeds, { siteHosts, ...request });
  const sitemapUrls = new Set(sitemaps.entries.map((entry) => entry.url));

  const delayMs = Math.max(
    options.minDelayMs,
    Math.min((robots.crawlDelaySeconds ?? 0) * 1000, MAX_CRAWL_DELAY_MS),
  );
  const seen = new Set<string>([crawlKey(startUrl)]);
  const linkQueue: QueueItem[] = [{ url: startUrl, depth: 0, via: 'SEED' }];
  // Insertion-ordered map: FIFO for sitemap-only pages with O(1) removal when a link finds them.
  const sitemapPending = new Map<string, QueueItem>();
  for (const entry of sitemaps.entries) {
    const key = crawlKey(entry.url);
    if (!seen.has(key)) {
      seen.add(key);
      sitemapPending.set(key, { url: entry.url, depth: 1, via: 'SITEMAP' });
    }
  }
  const takeSitemapItem = (): QueueItem | undefined => {
    const first = sitemapPending.entries().next();
    if (first.done) {
      return undefined;
    }
    sitemapPending.delete(first.value[0]);
    return first.value[1];
  };

  const stats: CrawlStats = { discovered: seen.size, crawled: 0, failed: 0, robotsBlocked: 0 };
  let fetched = 0;
  let unanswered = 0;
  let nextSlot = 0;
  let stoppedBecause: CrawlSummary['stoppedBecause'] = 'COMPLETED';
  const inFlight = new Set<Promise<void>>();

  async function waitForSlot(): Promise<void> {
    const now = Date.now();
    const wait = nextSlot - now;
    nextSlot = Math.max(now, nextSlot) + delayMs;
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  function enqueue(url: string, depth: number, via: DiscoverySource): void {
    if (isSignInUrl(url)) {
      return;
    }
    const key = crawlKey(url);
    if (!seen.has(key)) {
      seen.add(key);
      linkQueue.push({ url, depth, via });
      return;
    }
    // Known only from the sitemap so far: the site references it after all, so crawl it now.
    const pending = sitemapPending.get(key);
    if (pending) {
      sitemapPending.delete(key);
      linkQueue.push({ url: pending.url, depth, via });
    }
  }

  /**
   * Internal links, plus internal canonical targets: like search engines, we fetch the URL a
   * page declares canonical, so canonical checks (error page, redirect) have real data.
   */
  function enqueueLinks(extract: PageExtract, depth: number): void {
    if (depth + 1 > options.maxDepth) {
      return;
    }
    for (const link of extract.links) {
      if (link.internal) {
        enqueue(link.href, depth + 1, 'LINK');
      }
    }
    for (const canonical of extract.canonicals) {
      if (isInternalUrl(canonical, siteHosts)) {
        enqueue(canonical, depth + 1, 'CANONICAL');
      }
    }
    stats.discovered = seen.size;
  }

  async function crawlOne(item: QueueItem): Promise<void> {
    const inSitemap = sitemapUrls.has(item.url);
    const base = { url: item.url, depth: item.depth, discoveredVia: item.via, inSitemap };
    if (options.respectRobots && !robots.isAllowed(item.url)) {
      stats.robotsBlocked += 1;
      // Blocked URLs cost no request; record them (bounded) so reports can show what was skipped.
      if (stats.robotsBlocked > options.maxPages) {
        return;
      }
      await hooks.onPage({
        ...base,
        response: null,
        html: null,
        extract: null,
        classification: classifyPage(item.url, null),
        error: { code: 'ROBOTS_DISALLOWED', message: 'Blocked by robots.txt' },
        robotsBlocked: true,
      });
      return;
    }
    await waitForSlot();
    let result: FetchResult;
    try {
      result = await fetcher.fetch(item.url, request);
    } catch (error) {
      if (timeUp.aborted) {
        // We hung up, which says nothing about the page.
        return;
      }
      stats.failed += 1;
      unanswered += error instanceof FetchNetworkError ? 1 : 0;
      const code =
        error instanceof FetchBlockedError
          ? error.reason
          : error instanceof FetchNetworkError
            ? error.code
            : 'UNKNOWN';
      await hooks.onPage({
        ...base,
        response: null,
        html: null,
        extract: null,
        classification: classifyPage(item.url, null),
        error: { code, message: error instanceof Error ? error.message : String(error) },
        robotsBlocked: false,
      });
      return;
    }

    const finalUrl = normalizeUrl(result.url) ?? result.url;
    const finalInternal = isInternalUrl(finalUrl, siteHosts);
    if (finalUrl !== item.url && finalInternal) {
      seen.add(crawlKey(finalUrl));
    }
    const html =
      isHtml(result.contentType) && result.body && finalInternal
        ? result.body.toString('utf8')
        : null;
    const extract = html ? extractPage(html, finalUrl, siteHosts) : null;
    if (extract && result.status < 400) {
      enqueueLinks(extract, item.depth);
    }
    if (result.status >= 400) {
      stats.failed += 1;
      unanswered += result.status === 429 || result.status >= 500 ? 1 : 0;
    } else {
      stats.crawled += 1;
    }
    await hooks.onPage({
      ...base,
      response: {
        url: finalUrl,
        status: result.status,
        headers: result.headers,
        redirects: result.redirects,
        redirectError: result.redirectError,
        contentType: result.contentType,
        timing: result.timing,
        bytes: result.body?.length ?? 0,
        truncated: result.bodyTruncated,
        cookies: result.setCookies.map(redactCookieValue),
      },
      html,
      extract,
      classification: classifyPage(finalUrl, extract),
      error: null,
      robotsBlocked: false,
    });
  }

  for (;;) {
    if (timeUp.aborted) {
      stoppedBecause = 'TIME_LIMIT';
      break;
    }
    if (await options.shouldStop?.()) {
      stoppedBecause = 'CANCELLED';
      break;
    }
    if (fetched >= options.maxPages) {
      break;
    }
    const next = linkQueue.shift() ?? (inFlight.size === 0 ? takeSitemapItem() : undefined);
    if (!next) {
      if (inFlight.size === 0) {
        break;
      }
      await Promise.race(inFlight);
      continue;
    }
    // Only fetched URLs use the page budget: robots-disallowed ones are never requested.
    if (!options.respectRobots || robots.isAllowed(next.url)) {
      fetched += 1;
    }
    const task = crawlOne(next).finally(() => {
      inFlight.delete(task);
      hooks.onProgress?.({ ...stats });
    });
    inFlight.add(task);
    if (inFlight.size >= options.concurrency) {
      await Promise.race(inFlight);
    }
  }
  await Promise.allSettled(inFlight);
  if (stoppedBecause === 'COMPLETED') {
    // The last pages may have brought more to crawl than the limit leaves room for.
    if (linkQueue.length > 0 || sitemapPending.size > 0) {
      stoppedBecause = 'MAX_PAGES';
    } else if (unanswered > 0) {
      stoppedBecause = 'UNANSWERED';
    }
  }

  return {
    ...stats,
    unanswered,
    stoppedBecause,
    robots: {
      url: robots.url,
      status: robots.status,
      found: robots.found,
      sitemaps: robots.sitemaps,
      crawlDelaySeconds: robots.crawlDelaySeconds,
      importantPaths: IMPORTANT_PATHS.map((path) => ({
        path,
        allowed: robots.isAllowed(new URL(path, origin).href),
      })),
    },
    sitemaps: sitemaps.files,
    sitemapUrlCount: sitemaps.entries.length,
    durationMs: Date.now() - started,
  };
}
