import { createSafeFetcher, type SafeFetcher } from '@qa/crawler';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AssetCache,
  type CaptureResult,
  capturePage,
  compareScreenshots,
  HostGate,
  launchBrowser,
  openSession,
  runUxTests,
  thumbnail,
  toWebp,
  type UxPlan,
} from '../src/index.js';
import { type FixtureShop, startFixtureShop } from '../src/testing/fixture-shop.js';

const HOST = 'shop.test';
/** An off-site host (reserved .test TLD) the request guard must refuse. */
const OFFSITE = 'http://elsewhere.test';
const DESKTOP = { name: 'desktop', width: 1440, height: 900 };
const MOBILE = { name: 'mobile', width: 390, height: 844 };

describe('browser engine', () => {
  let shop: FixtureShop;
  let fetcher: SafeFetcher;
  let browser: Browser;
  const capture = (path: string, viewport = DESKTOP): Promise<CaptureResult> =>
    capturePage(browser, {
      url: `http://${HOST}${path}`,
      viewport,
      fetcher,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
    });

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: HOST, offsiteUrl: `${OFFSITE}/landing` });
    fetcher = createSafeFetcher({
      userAgent: 'QA-Test/1.0',
      retries: 0,
      maxBodyBytes: 15 * 1024 * 1024,
      connectOverrides: { [HOST]: { host: shop.address, port: shop.port } },
    });
    browser = await launchBrowser().catch((error: unknown) => {
      throw new Error(
        `Chromium could not start (${String(error).split('\n')[0]}). Run \`pnpm --filter @qa/browser install-browser\` once.`,
      );
    });
  });
  afterAll(async () => {
    await browser?.close();
    await fetcher?.close();
    await shop?.close();
  });

  it('finds nothing on clean pages, ignoring the off-canvas menu and the cookie banner', async () => {
    for (const viewport of [DESKTOP, MOBILE]) {
      const result = await capture('/products/linen-shirt', viewport);
      expect(result.error).toBeNull();
      expect(result.status).toBe(200);
      const layout = result.layout;
      expect(layout?.scrollWidth).toBeLessThanOrEqual(viewport.width);
      expect(layout?.overflowing).toEqual([]);
      expect(layout?.obscuredControls).toEqual([]);
      expect(layout?.clippedText).toEqual([]);
      expect(layout?.smallTargets).toEqual([]);
      expect(layout?.smallText).toEqual([]);
      expect(layout?.images.filter((image) => image.broken || !image.hasDimensions)).toEqual([]);
      // Only the store's analytics beacon is held back (D-045).
      expect(result.log.blockedRequests.filter((entry) => entry.reason !== 'TELEMETRY')).toEqual(
        [],
      );
    }
  });

  it('measures the seeded layout defects on mobile', async () => {
    const result = await capture('/products/broken-layout', MOBILE);
    const layout = result.layout;
    expect(layout?.scrollWidth).toBeGreaterThan(MOBILE.width);
    expect(layout?.overflowing.map((item) => item.selector)).toEqual([
      expect.stringContaining('div.promo'),
    ]);
    // Measured after scrolling for hit-testing: still in document coordinates, under the button.
    const pair = layout?.obscuredControls[0];
    expect(Math.abs((pair?.control.box.y ?? 0) - (pair?.coveredBy.box.y ?? -999))).toBeLessThan(10);
    expect(layout?.obscuredControls[0]).toMatchObject({
      control: { text: 'Size guide' },
      coveredBy: { text: 'Chat with us' },
    });
    expect(layout?.clippedText.map((item) => item.selector)).toEqual([
      expect.stringContaining('p.clipped'),
    ]);
    expect(layout?.smallTargets.map((item) => item.text)).toEqual(['i', '?']);
    expect(layout?.smallText.map((item) => item.selector)).toEqual(
      expect.arrayContaining([expect.stringContaining('p.fine-print')]),
    );
    const image = (cls: string) => layout?.images.find((item) => item.selector.includes(cls));
    expect(image('missing')?.broken).toBe(true);
    expect(image('distorted')).toMatchObject({
      naturalWidth: 400,
      naturalHeight: 200,
      objectFit: 'fill',
      box: { width: 200, height: 200 },
    });
    expect(image('upscaled')).toMatchObject({ naturalWidth: 100, box: { width: 300 } });
    expect(image('no-dims')?.hasDimensions).toBe(false);
    expect(image('overflowing')?.overflowsContainer).toBe(true);
    expect(result.log.failedRequests.map((item) => item.url)).toContain(
      `http://${HOST}/images/missing.png`,
    );

    const desktop = await capture('/products/broken-layout', DESKTOP);
    expect(desktop.layout?.overflowing).toEqual([]);
    expect(desktop.layout?.smallTargets).toEqual([]);
  });

  it('serves every request through the guard: blocked hosts, cookies and carts work', async () => {
    const blocked = await capturePage(browser, {
      url: `${OFFSITE}/`,
      viewport: DESKTOP,
      fetcher,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
    });
    expect(blocked.error).not.toBeNull();
    expect(blocked.log.blockedRequests).toEqual([{ url: `${OFFSITE}/`, reason: 'NOT_ALLOWED' }]);

    // Redirects are followed inside the guard: same-site hops load, off-site hops are blocked.
    const about = await capture('/go-about');
    expect(about.status).toBe(200);
    expect(about.layout?.overflowing).toEqual([]);
    const away = await capture('/go-away');
    expect(away.log.blockedRequests).toEqual([
      { url: `${OFFSITE}/landing`, reason: 'NOT_ALLOWED' },
    ]);

    const session = await openSession(browser, {
      viewport: DESKTOP,
      fetcher,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
    });
    try {
      await session.page.goto(`http://${HOST}/products/linen-shirt`);
      await session.page.getByRole('button', { name: 'Add to cart' }).click();
      await session.page.waitForURL('**/cart');
      await session.page.locator('.cart-item').first().waitFor();
      const cart = await session.page.evaluate(async () => (await fetch('/cart.js')).json());
      expect(cart).toMatchObject({ item_count: 1, items: [{ variant_id: 41, quantity: 1 }] });
    } finally {
      await session.close();
    }
  });

  it('keeps audits out of the store’s analytics', async () => {
    const before = shop.requestCount('/api/collect');
    const result = await capture('/');
    expect(result.error).toBeNull();
    expect(shop.requestCount('/api/collect') - before).toBe(0);
    expect(result.log.blockedRequests).toContainEqual({
      url: `http://${HOST}/api/collect`,
      reason: 'TELEMETRY',
    });
  });

  it('downloads the theme’s CDN files once for all captures sharing a cache', async () => {
    const assetCache = new AssetCache();
    const before = shop.themeScriptRequests();
    for (const viewport of [DESKTOP, MOBILE]) {
      const result = await capturePage(browser, {
        url: `http://${HOST}/`,
        viewport,
        fetcher,
        isAllowedHost: (host) => host === HOST,
        userAgent: 'QA-Test/1.0',
        assetCache,
      });
      expect(result.error).toBeNull();
    }
    expect(shop.themeScriptRequests() - before).toBe(1);
  });

  it('renders the viewports of one page from a single page request when sharing a page cache', async () => {
    const documentCache = new AssetCache(1024 * 1024, 60_000);
    const path = '/collections/all';
    const before = shop.requestCount(path);
    const results = await Promise.all(
      [DESKTOP, MOBILE].map((viewport) =>
        capturePage(browser, {
          url: `http://${HOST}${path}`,
          viewport,
          fetcher,
          isAllowedHost: (host) => host === HOST,
          userAgent: 'QA-Test/1.0',
          documentCache,
        }),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(shop.requestCount(path) - before).toBe(1);
  });

  it('never measures a page the store blocked, and waits out its 429 once', async () => {
    shop.setFaults({ rateLimit: true });
    try {
      const started = Date.now();
      const result = await capturePage(browser, {
        url: `http://${HOST}/products/linen-shirt`,
        viewport: DESKTOP,
        fetcher,
        isAllowedHost: (host) => host === HOST,
        userAgent: 'QA-Test/1.0',
        gate: new HostGate(4),
      });
      expect(result.layout).toBeNull();
      expect(result.screenshot).toBeNull();
      expect(result.status).toBe(429);
      expect(result.error).toBe(
        'The store’s rate limiting or bot protection blocked the page (rate limited, HTTP 429); UI checks skipped',
      );
      // The second try came after the store's Retry-After (1 s).
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
    } finally {
      shop.setFaults({ rateLimit: false });
    }
  });

  it('stores WebP screenshots and diffs them', async () => {
    const clean = await capture('/products/canvas-tote', DESKTOP);
    const again = await capture('/products/canvas-tote', DESKTOP);
    const other = await capture('/products/wool-beanie', DESKTOP);
    if (!clean.screenshot || !again.screenshot || !other.screenshot) {
      throw new Error('missing screenshots');
    }
    const webp = await toWebp(clean.screenshot);
    expect(webp.width).toBe(1440);
    expect(webp.image.subarray(8, 12).toString()).toBe('WEBP');
    expect((await thumbnail(clean.screenshot)).length).toBeGreaterThan(100);
    expect((await compareScreenshots(clean.screenshot, again.screenshot)).changedRatio).toBe(0);
    const diff = await compareScreenshots(clean.screenshot, other.screenshot);
    expect(diff.changedRatio).toBeGreaterThan(0.001);
    expect(diff.diff.length).toBeGreaterThan(100);
  });
});

describe('UX Basic tests', () => {
  let shop: FixtureShop;
  let fetcher: SafeFetcher;
  let browser: Browser;
  const plan: UxPlan = {
    origin: `http://${HOST}`,
    pages: [
      { url: `http://${HOST}/`, pageType: 'HOME' },
      { url: `http://${HOST}/products/linen-shirt`, pageType: 'PRODUCT' },
      { url: `http://${HOST}/collections/all`, pageType: 'COLLECTION' },
    ],
    searchTerm: 'linen',
    desktop: DESKTOP,
    mobile: MOBILE,
    variantProducts: [
      { url: `http://${HOST}/products/trail-sneaker`, admin: null },
      { url: `http://${HOST}/products/linen-shirt`, admin: null },
    ],
  };
  const run = () =>
    runUxTests(browser, plan, {
      fetcher,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
    });

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: HOST, offsiteUrl: `${OFFSITE}/landing` });
    fetcher = createSafeFetcher({
      userAgent: 'QA-Test/1.0',
      retries: 0,
      connectOverrides: { [HOST]: { host: shop.address, port: shop.port } },
    });
    browser = await launchBrowser();
  });
  afterAll(async () => {
    await browser?.close();
    await fetcher?.close();
    await shop?.close();
  });

  it('verifies the shopping journey by outcome and leaves no cart behind', async () => {
    const results = await run();
    const status = Object.fromEntries(results.map((result) => [result.testId, result.status]));
    expect(status).toEqual({
      'page.console_errors': 'PASSED',
      'page.failed_requests': 'PASSED',
      'nav.links_resolve': 'PASSED',
      'nav.mobile_menu': 'PASSED',
      'search.results': 'PASSED',
      'cart.add_to_cart': 'PASSED',
      'cart.page_line': 'PASSED',
      'checkout.reachable': 'PASSED',
      'variant.matrix': 'PASSED',
      'variant.price': 'PASSED',
      'variant.availability': 'PASSED',
      'variant.url': 'PASSED',
      'variant.image': 'PASSED',
      'cart.empty_state': 'PASSED',
    });
    const add = results.find((result) => result.testId === 'cart.add_to_cart');
    expect(add?.actual).toBe('item count 0 → 1; variants in cart: 41');
    expect(results.find((result) => result.testId === 'checkout.reachable')?.actual).toMatch(
      /^Stopped at .*\/checkouts\//,
    );
    // The variant aspects share the matrix test's screenshot.
    expect(
      results
        .filter((result) => !/^variant\.(price|availability|url|image)$/.test(result.testId))
        .every((result) => result.screenshot !== null),
    ).toBe(true);
    // Every cart the tests created was emptied again.
    expect([...shop.carts.values()].every((items) => items.length === 0)).toBe(true);
  });

  it('reports tests the store blocked as unfinished, not as defects', async () => {
    shop.setFaults({ rateLimit: true });
    try {
      const results = await runUxTests(browser, plan, {
        fetcher,
        isAllowedHost: (host) => host === HOST,
        userAgent: 'QA-Test/1.0',
        gate: new HostGate(4),
      });
      const status = Object.fromEntries(results.map((result) => [result.testId, result.status]));
      expect(status).toEqual({
        'page.console_errors': 'ERRORED',
        'page.failed_requests': 'ERRORED',
        'nav.links_resolve': 'ERRORED',
        'nav.mobile_menu': 'ERRORED',
        'search.results': 'ERRORED',
        'cart.add_to_cart': 'ERRORED',
        'cart.page_line': 'SKIPPED',
        'checkout.reachable': 'SKIPPED',
        'variant.matrix': 'ERRORED',
        'variant.price': 'ERRORED',
        'variant.availability': 'ERRORED',
        'variant.url': 'ERRORED',
        'variant.image': 'ERRORED',
        'cart.empty_state': 'ERRORED',
      });
      expect(results.find((result) => result.testId === 'nav.mobile_menu')).toMatchObject({
        actual: 'Blocked by the store',
        failureReason:
          'The store’s rate limiting or bot protection blocked the page (rate limited, HTTP 429)',
      });
    } finally {
      shop.setFaults({ rateLimit: false });
    }
  });

  it('fails tests whose business outcome is wrong even when clicks succeed', async () => {
    shop.setFaults({ cart: true, mobileMenu: true, search: true });
    try {
      const results = await run();
      const by = (id: string) => results.find((result) => result.testId === id);
      expect(by('cart.add_to_cart')).toMatchObject({
        status: 'FAILED',
        failureReason: 'The button responded but the cart did not change',
      });
      expect(by('nav.mobile_menu')?.status).toBe('FAILED');
      expect(by('search.results')?.status).toBe('FAILED');
      expect(by('cart.page_line')?.status).toBe('SKIPPED');
      expect(by('checkout.reachable')?.status).toBe('SKIPPED');
      expect(by('cart.empty_state')?.status).toBe('PASSED');
    } finally {
      shop.setFaults({ cart: false, mobileMenu: false, search: false });
    }
  });
});
