import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type CrawledPage, crawlSite } from '../src/crawl/crawler.js';
import { checkLinks } from '../src/links/link-checker.js';
import { CookieJar } from '../src/net/cookie-jar.js';
import { createSafeFetcher, type SafeFetcher } from '../src/net/safe-fetch.js';
import { StorefrontUnavailableError, unlockStorefront } from '../src/shopify/password.js';
import { type FixtureStore, startFixtureStore } from '../src/testing/fixture-store.js';

const UA = 'QAIntelligenceBot/test';

async function crawl(
  fetcher: SafeFetcher,
  origin: string,
  overrides: Partial<Parameters<typeof crawlSite>[1]> = {},
) {
  const pages: CrawledPage[] = [];
  const summary = await crawlSite(
    fetcher,
    {
      startUrl: `${origin}/`,
      maxPages: 50,
      maxDepth: 3,
      concurrency: 3,
      minDelayMs: 0,
      timeLimitMs: 60_000,
      respectRobots: true,
      userAgent: UA,
      ...overrides,
    },
    { onPage: async (page) => void pages.push(page) },
  );
  const byPath = new Map(
    pages.map((page) => [new URL(page.url).pathname + new URL(page.url).search, page]),
  );
  return { summary, pages, byPath };
}

describe('crawlSite', () => {
  let store: FixtureStore;
  let fetcher: SafeFetcher;

  beforeAll(async () => {
    store = await startFixtureStore();
    fetcher = createSafeFetcher({ userAgent: UA, allowPrivateNetworks: true, retries: 0 });
  });
  afterAll(async () => {
    await fetcher.close();
    await store.close();
  });

  it('discovers, classifies and records the storefront', async () => {
    const { summary, byPath } = await crawl(fetcher, store.origin);
    expect(byPath.get('/')?.classification).toEqual({ type: 'HOME', source: 'SHOPIFY_ANALYTICS' });
    expect(byPath.get('/collections/all')?.classification.type).toBe('COLLECTION');
    expect(byPath.get('/products/alpha')?.classification.type).toBe('PRODUCT');
    expect(byPath.get('/blogs/news/hello')?.classification.type).toBe('ARTICLE');
    expect(byPath.get('/products/alpha')?.extract?.shopify.resourceId).toBe('101');
    expect(summary.robots).toMatchObject({ found: true, status: 200 });
    // index + products + gzipped blogs; the cross-site child sitemap is ignored
    expect(summary.sitemaps.map((file) => file.kind)).toEqual(['index', 'urlset', 'urlset']);
    expect(summary.sitemapUrlCount).toBe(4);
  });

  it('never crawls tracking-parameter or variant duplicates twice', async () => {
    const { pages } = await crawl(fetcher, store.origin);
    const paths = pages.map((page) => new URL(page.url).pathname);
    expect(paths.filter((path) => path === '/collections/all')).toHaveLength(1);
    expect(paths.filter((path) => path === '/products/alpha')).toHaveLength(1);
  });

  it('respects robots.txt and leaves external links alone', async () => {
    const { byPath, summary } = await crawl(fetcher, store.origin);
    expect(byPath.get('/cart')?.robotsBlocked).toBe(true);
    expect(byPath.get('/private/secret')?.error?.code).toBe('ROBOTS_DISALLOWED');
    expect(summary.robotsBlocked).toBe(2);
    expect(store.requests.some((request) => request.path === '/cart')).toBe(false);
    expect([...byPath.keys()].some((path) => path.includes('external'))).toBe(false);
  });

  it('fetches internal canonical targets so canonical checks have data', async () => {
    const { byPath } = await crawl(fetcher, store.origin);
    // Every fixture page declares /canonical-of-<type>, which the store answers with a 404.
    const canonical = byPath.get('/canonical-of-product');
    expect(canonical).toMatchObject({ discoveredVia: 'CANONICAL' });
    expect(canonical?.response?.status).toBe(404);
  });

  it('finds sitemap-only (orphan) pages after the link graph', async () => {
    const { byPath } = await crawl(fetcher, store.origin);
    expect(byPath.get('/products/orphan')).toMatchObject({
      discoveredVia: 'SITEMAP',
      inSitemap: true,
    });
    expect(byPath.get('/products/alpha')).toMatchObject({ discoveredVia: 'LINK', inSitemap: true });
  });

  it('records redirects, loops and errors as evidence', async () => {
    const { byPath } = await crawl(fetcher, store.origin);
    expect(byPath.get('/old-path')?.response?.redirects.map((hop) => hop.status)).toEqual([
      301, 302,
    ]);
    expect(byPath.get('/loop-a')?.response?.redirectError).toBe('LOOP');
    expect(byPath.get('/missing')?.response?.status).toBe(404);
  });

  it('honours depth and page limits', async () => {
    const shallow = await crawl(fetcher, store.origin, { maxDepth: 1 });
    expect(shallow.byPath.has('/blogs/news/hello')).toBe(true); // via sitemap
    expect(shallow.byPath.has('/deep/1')).toBe(false);
    const capped = await crawl(fetcher, store.origin, { maxPages: 3 });
    expect(capped.pages).toHaveLength(3);
    expect(capped.summary.stoppedBecause).toBe('MAX_PAGES');
  });

  it('does not spend the page budget on URLs robots.txt blocks', async () => {
    // The home page links /cart and /private/secret (both disallowed) among its first links.
    const { pages, summary } = await crawl(fetcher, store.origin, { maxPages: 8 });
    expect(pages.filter((page) => !page.robotsBlocked)).toHaveLength(8);
    expect(summary.robotsBlocked).toBe(2);
    expect(summary.stoppedBecause).toBe('MAX_PAGES');
  });

  it('stops when cancelled', async () => {
    let calls = 0;
    const { summary, pages } = await crawl(fetcher, store.origin, {
      shouldStop: async () => ++calls > 2,
    });
    expect(summary.stoppedBecause).toBe('CANCELLED');
    expect(pages.length).toBeLessThanOrEqual(3);
  });

  it('ends with the pages it has when the store stops answering', async () => {
    const stuck = await startFixtureStore({ silent: ['/collections/all', '/blogs/news'] });
    try {
      const { summary, byPath } = await crawl(fetcher, stuck.origin, { timeLimitMs: 500 });
      expect(summary.stoppedBecause).toBe('TIME_LIMIT');
      expect(summary.durationMs).toBeLessThan(5_000);
      expect(byPath.get('/')?.response?.status).toBe(200);
      // We hung up on this one: that is no finding about it.
      expect(stuck.requests.some((request) => request.path === '/collections/all')).toBe(true);
      expect(byPath.has('/collections/all')).toBe(false);
    } finally {
      await stuck.close();
    }
  });

  it('calls a crawl complete only when the store answered for every page', async () => {
    const busy = await startFixtureStore({ answers: { '/pages/about': 503 } });
    const gone = await startFixtureStore({ answers: { '/pages/about': 404 } });
    try {
      const { summary, byPath } = await crawl(fetcher, busy.origin);
      expect(summary).toMatchObject({ stoppedBecause: 'UNANSWERED', unanswered: 1 });
      expect(byPath.get('/pages/about')?.response?.status).toBe(503);
      // A page that isn't there is an answer.
      expect((await crawl(fetcher, gone.origin)).summary).toMatchObject({
        stoppedBecause: 'COMPLETED',
        unanswered: 0,
      });
    } finally {
      await Promise.all([busy.close(), gone.close()]);
    }
  });

  it('knows that the last page the limit allows may link to more', async () => {
    const { summary } = await crawl(fetcher, store.origin, { maxPages: 1 });
    expect(summary).toMatchObject({ stoppedBecause: 'MAX_PAGES', crawled: 1 });
  });

  it('counts the sitemap into that time', async () => {
    const stuck = await startFixtureStore({ silent: ['/sitemap_products_1.xml'] });
    try {
      const { summary, pages } = await crawl(fetcher, stuck.origin, { timeLimitMs: 300 });
      expect(summary).toMatchObject({ stoppedBecause: 'TIME_LIMIT', crawled: 0, failed: 0 });
      expect(summary.sitemaps.map((file) => file.kind)).toEqual(['index']);
      expect(pages).toEqual([]);
    } finally {
      await stuck.close();
    }
  });
});

describe('password-protected storefronts', () => {
  let store: FixtureStore;
  let fetcher: SafeFetcher;

  beforeAll(async () => {
    store = await startFixtureStore({ password: 'letmein' });
    fetcher = createSafeFetcher({ userAgent: UA, allowPrivateNetworks: true, retries: 0 });
  });
  afterAll(async () => {
    await fetcher.close();
    await store.close();
  });

  it('rejects a wrong password and unlocks with the right one', async () => {
    expect(await unlockStorefront(fetcher, store.origin, 'nope', new CookieJar())).toBe(
      'INVALID_PASSWORD',
    );
    const jar = new CookieJar();
    expect(await unlockStorefront(fetcher, store.origin, 'letmein', jar)).toBe('OK');
    const { byPath } = await crawl(fetcher, store.origin, { cookieJar: jar });
    expect(byPath.get('/')?.classification.type).toBe('HOME');
    expect(byPath.get('/products/alpha')?.response?.status).toBe(200);
  });

  it('never calls a password wrong that the store didn’t look at', async () => {
    const busy = await startFixtureStore({
      password: 'letmein',
      answers: { 'POST /password': 429 },
    });
    try {
      await expect(
        unlockStorefront(fetcher, busy.origin, 'letmein', new CookieJar()),
      ).rejects.toMatchObject({ status: 429, passing: true });
    } finally {
      await busy.close();
    }
  });

  it('reports a throttled store instead of calling it unprotected', async () => {
    const throttled = await startFixtureStore({ password: 'letmein', rateLimited: true });
    try {
      await expect(
        unlockStorefront(fetcher, throttled.origin, 'letmein', new CookieJar()),
      ).rejects.toBeInstanceOf(StorefrontUnavailableError);
    } finally {
      await throttled.close();
    }
  });
});

describe('checkLinks', () => {
  let store: FixtureStore;
  let fetcher: SafeFetcher;

  beforeAll(async () => {
    store = await startFixtureStore();
    fetcher = createSafeFetcher({ userAgent: UA, allowPrivateNetworks: true, retries: 0 });
  });
  afterAll(async () => {
    await fetcher.close();
    await store.close();
  });

  it('falls back to GET when HEAD is rejected and uses the cache', async () => {
    const cached = new Map<
      string,
      {
        url: string;
        status: number | null;
        finalUrl: string | null;
        redirectCount: number;
        error: string | null;
        checkedAt: string;
      }
    >();
    const cache = {
      get: async (url: string) => cached.get(url) ?? null,
      set: async (url: string, result: typeof cached extends Map<string, infer R> ? R : never) =>
        void cached.set(url, result),
    };
    const urls = [
      `${store.origin}/head-not-allowed`,
      `${store.origin}/missing`,
      `${store.origin}/old-path`,
    ];
    const results = await checkLinks(fetcher, urls, { cache, timeLimitMs: 60_000 });
    expect(results.get(urls[0] as string)?.status).toBe(200);
    expect(results.get(urls[1] as string)?.status).toBe(404);
    expect(results.get(urls[2] as string)).toMatchObject({ status: 200, redirectCount: 2 });
    const before = store.requests.length;
    await checkLinks(fetcher, urls, { cache, timeLimitMs: 60_000 });
    expect(store.requests.length).toBe(before);
  });

  it('gives up on links that never answer, and says nothing about them', async () => {
    const silent = Array.from({ length: 40 }, (_, index) => `/silent/${index}`);
    const stuck = await startFixtureStore({ silent });
    const kept: string[] = [];
    const cache = { get: async () => null, set: async (url: string) => void kept.push(url) };
    const started = Date.now();
    try {
      const answering = `${store.origin}/missing`;
      const links = [answering, ...silent.map((path) => `${stuck.origin}${path}`)];
      const results = await checkLinks(fetcher, links, { cache, timeLimitMs: 500 });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect([...results.keys()]).toEqual([answering]);
      expect(kept).toEqual([answering]);
    } finally {
      await stuck.close();
    }
  });

  it('calls a link broken that takes too long by itself', async () => {
    const stuck = await startFixtureStore({ silent: ['/slow'] });
    try {
      const link = `${stuck.origin}/slow`;
      const results = await checkLinks(fetcher, [link], { timeLimitMs: 60_000, timeoutMs: 200 });
      expect(results.get(link)).toMatchObject({ status: null, error: 'ETIMEDOUT' });
    } finally {
      await stuck.close();
    }
  });

  it('stops when cancelled', async () => {
    const before = store.requests.length;
    const results = await checkLinks(fetcher, [`${store.origin}/`], {
      timeLimitMs: 60_000,
      shouldStop: async () => true,
    });
    expect(results.size).toBe(0);
    expect(store.requests.length).toBe(before);
  });
});
