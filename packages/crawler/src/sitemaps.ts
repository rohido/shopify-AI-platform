import { gunzipSync } from 'node:zlib';
import { load } from 'cheerio';
import type { CookieJar } from './net/cookie-jar.js';
import type { SafeFetcher } from './net/safe-fetch.js';
import { isInternalUrl, normalizeUrl } from './url/normalize.js';

export interface SitemapFile {
  url: string;
  status: number | null;
  kind: 'index' | 'urlset' | 'invalid' | 'unreachable';
  entryCount: number;
}

export interface SitemapEntry {
  url: string;
  lastmod: string | null;
  sitemapUrl: string;
}

export interface SitemapResult {
  files: SitemapFile[];
  entries: SitemapEntry[];
}

interface LoadSitemapOptions {
  siteHosts: ReadonlySet<string>;
  maxFiles?: number;
  maxEntries?: number;
  cookieJar?: CookieJar;
  /** Once it is aborted, the result holds what was read until then. */
  signal?: AbortSignal;
}

const MAX_SITEMAP_BYTES = 50 * 1024 * 1024;

/**
 * Walks sitemap indexes breadth-first from the seed sitemaps (robots.txt `Sitemap:` lines or
 * /sitemap.xml). Only same-site sitemaps and URLs are accepted. Shopify publishes an index pointing
 * at per-type sitemaps (products, collections, pages, blogs).
 */
export async function loadSitemaps(
  fetcher: SafeFetcher,
  seeds: readonly string[],
  options: LoadSitemapOptions,
): Promise<SitemapResult> {
  const maxFiles = options.maxFiles ?? 50;
  const maxEntries = options.maxEntries ?? 50_000;
  const queue = seeds
    .map((seed) => normalizeUrl(seed))
    .filter((url): url is string => url !== null && isInternalUrl(url, options.siteHosts));
  const seen = new Set<string>(queue);
  const files: SitemapFile[] = [];
  const entries: SitemapEntry[] = [];
  const seenEntries = new Set<string>();

  while (queue.length > 0 && files.length < maxFiles && entries.length < maxEntries) {
    if (options.signal?.aborted) {
      break;
    }
    const url = queue.shift() as string;
    let status: number | null = null;
    let xml: string | null = null;
    try {
      const result = await fetcher.fetch(url, {
        headers: { accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5' },
        ...(options.cookieJar ? { cookieJar: options.cookieJar } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      status = result.status;
      if (result.status >= 200 && result.status < 300 && result.body) {
        xml = decodeSitemapBody(result.body);
      }
    } catch {
      if (options.signal?.aborted) {
        break;
      }
      status = null;
    }
    if (xml === null) {
      files.push({ url, status, kind: status === null ? 'unreachable' : 'invalid', entryCount: 0 });
      continue;
    }

    const $ = load(xml, { xml: true });
    const childSitemaps = $('sitemapindex > sitemap > loc');
    if (childSitemaps.length > 0) {
      let count = 0;
      childSitemaps.each((_, element) => {
        const child = normalizeUrl($(element).text(), url);
        if (child && isInternalUrl(child, options.siteHosts) && !seen.has(child)) {
          seen.add(child);
          queue.push(child);
          count += 1;
        }
      });
      files.push({ url, status, kind: 'index', entryCount: count });
      continue;
    }

    const urlNodes = $('urlset > url');
    if (urlNodes.length === 0) {
      files.push({ url, status, kind: 'invalid', entryCount: 0 });
      continue;
    }
    let count = 0;
    urlNodes.each((_, element) => {
      if (entries.length >= maxEntries) {
        return false;
      }
      const loc = normalizeUrl($(element).children('loc').first().text(), url);
      if (!loc || !isInternalUrl(loc, options.siteHosts) || seenEntries.has(loc)) {
        return undefined;
      }
      seenEntries.add(loc);
      const lastmod = $(element).children('lastmod').first().text().trim();
      entries.push({ url: loc, lastmod: lastmod || null, sitemapUrl: url });
      count += 1;
      return undefined;
    });
    files.push({ url, status, kind: 'urlset', entryCount: count });
  }

  return { files, entries };
}

/** Sitemaps may be served gzipped without Content-Encoding (`.xml.gz`); detect by magic bytes. */
function decodeSitemapBody(body: Buffer): string {
  if (body.length > 2 && body[0] === 0x1f && body[1] === 0x8b) {
    return gunzipSync(body, { maxOutputLength: MAX_SITEMAP_BYTES }).toString('utf8');
  }
  return body.toString('utf8');
}
