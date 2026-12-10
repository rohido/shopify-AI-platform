import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCart } from '../src/cart-state.js';
import {
  AssetCache,
  type CaptureResult,
  capturePage,
  compareScreenshots,
  type EgressProxy,
  HostGate,
  launchBrowser,
  openSession,
  runUxTests,
  startEgressProxy,
  thumbnail,
  toWebp,
  type UxPlan,
  unlockStorefrontInBrowser,
} from '../src/index.js';
import { type FixtureShop, startFixtureShop } from '../src/testing/fixture-shop.js';

/** A WebM file starts with the EBML header. */
const WEBM_MAGIC = '1a45dfa3';

const HOST = 'shop.test';
/** An off-site host (reserved .test TLD) the request guard must refuse. */
const OFFSITE = 'http://elsewhere.test';
const DESKTOP = { name: 'desktop', width: 1440, height: 900 };
const MOBILE = { name: 'mobile', width: 390, height: 844 };

describe('browser engine', () => {
  let shop: FixtureShop;
  let proxy: EgressProxy;
  let browser: Browser;
  const capture = (path: string, viewport = DESKTOP): Promise<CaptureResult> =>
    capturePage(browser, {
      url: `http://${HOST}${path}`,
      viewport,
      proxyUrl: proxy.url,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
    });

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: HOST, offsiteUrl: `${OFFSITE}/landing` });
    // Chromium's only way out: the fixture host, nothing else.
    proxy = await startEgressProxy({
      isAllowedHost: (host) => host === HOST,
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
    await proxy?.close();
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
      proxyUrl: proxy.url,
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
      proxyUrl: proxy.url,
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

  it('says an open store needs no unlock', async () => {
    const result = await unlockStorefrontInBrowser(browser, {
      origin: `http://${HOST}`,
      password: 'unused',
      proxyUrl: proxy.url,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
    });
    expect(result).toEqual({ status: 'NOT_PROTECTED' });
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
        proxyUrl: proxy.url,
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
          proxyUrl: proxy.url,
          isAllowedHost: (host) => host === HOST,
          userAgent: 'QA-Test/1.0',
          documentCache,
        }),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(shop.requestCount(path) - before).toBe(1);
  });

  it('serves shared copies whose headers repeat (HTTP/2 joins them with newlines)', async () => {
    const documentCache = new AssetCache(1024 * 1024, 60_000);
    const url = `http://${HOST}/pages/about`;
    documentCache.put(url, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        vary: 'Accept\naccept-encoding',
        'server-timing': 'processing;dur=14\ncfRequestDuration;dur=40',
      },
      body: Buffer.from(
        '<!doctype html><html lang="en"><title>About</title><h1>About us</h1></html>',
      ),
    });
    const result = await capturePage(browser, {
      url,
      viewport: DESKTOP,
      proxyUrl: proxy.url,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
      documentCache,
      timeoutMs: 10_000,
    });
    expect(result.error).toBeNull();
    expect(result.status).toBe(200);
  });

  it('never measures a page the store blocked, and waits out its 429 once', async () => {
    shop.setFaults({ rateLimit: true });
    try {
      const started = Date.now();
      const result = await capturePage(browser, {
        url: `http://${HOST}/products/linen-shirt`,
        viewport: DESKTOP,
        proxyUrl: proxy.url,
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

describe('storefront password', () => {
  const PASSWORD = 'open-sesame';
  let shop: FixtureShop;
  let proxy: EgressProxy;
  let browser: Browser;
  const origin = `http://${HOST}`;
  const isAllowedHost = (host: string) => host === HOST;
  const unlock = (password: string) =>
    unlockStorefrontInBrowser(browser, {
      origin,
      password,
      proxyUrl: proxy.url,
      isAllowedHost,
      userAgent: 'QA-Test/1.0',
    });
  const capture = (cookies: { name: string; value: string; url: string }[] = []) =>
    capturePage(browser, {
      url: `${origin}/products/linen-shirt`,
      viewport: DESKTOP,
      proxyUrl: proxy.url,
      isAllowedHost,
      userAgent: 'QA-Test/1.0',
      cookies,
    });

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: HOST, password: PASSWORD });
    proxy = await startEgressProxy({
      isAllowedHost,
      connectOverrides: { [HOST]: { host: shop.address, port: shop.port } },
    });
    browser = await launchBrowser();
  });
  afterAll(async () => {
    await browser?.close();
    await proxy?.close();
    await shop?.close();
  });

  it('reports the password page as a locked store, never as the page', async () => {
    const started = Date.now();
    const locked = await capture();
    expect(locked.layout).toBeNull();
    expect(locked.error).toBe(
      'The storefront password page was shown instead of the page; UI checks skipped',
    );
    // No pointless wait-and-retry for a locked store.
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('unlocks with the right password through a form hidden in a dialog', async () => {
    expect(await unlock('wrong')).toEqual({ status: 'INVALID_PASSWORD' });
    const result = await unlock(PASSWORD);
    expect(result.status).toBe('OK');
    const cookies = result.status === 'OK' ? result.cookies : [];
    expect(cookies).toContainEqual({ name: 'storefront_digest', value: 'ok', url: origin });
    const page = await capture(cookies);
    expect(page.error).toBeNull();
    expect(page.status).toBe(200);
  });
});

describe('UX Basic tests', () => {
  let shop: FixtureShop;
  let proxy: EgressProxy;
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
      proxyUrl: proxy.url,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
    });

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: HOST, offsiteUrl: `${OFFSITE}/landing` });
    // One proxy serves a dozen full UX runs here: lift its lifetime caps (a real session gets one
    // proxy per audit).
    proxy = await startEgressProxy({
      isAllowedHost: (host) => host === HOST,
      connectOverrides: { [HOST]: { host: shop.address, port: shop.port } },
      maxConnections: 50_000,
      maxBytes: 4 * 1024 * 1024 * 1024,
    });
    browser = await launchBrowser();
  });
  afterAll(async () => {
    await browser?.close();
    await proxy?.close();
    await shop?.close();
  });

  it('verifies the shopping journey by outcome and leaves no cart behind', async () => {
    shop.formPosts.length = 0;
    const results = await run();
    const status = Object.fromEntries(results.map((result) => [result.testId, result.status]));
    expect(status).toEqual({
      'page.console_errors': 'PASSED',
      'page.failed_requests': 'PASSED',
      'a11y.violations': 'PASSED',
      'nav.links_resolve': 'PASSED',
      'nav.mobile_menu': 'PASSED',
      'nav.mobile_reach': 'PASSED',
      'nav.mega_menu': 'PASSED',
      'nav.sticky_header': 'PASSED',
      'nav.breadcrumbs': 'PASSED',
      'search.results': 'PASSED',
      'form.newsletter_required': 'PASSED',
      'form.newsletter_email': 'PASSED',
      'form.contact_required': 'PASSED',
      'form.contact_email': 'PASSED',
      'collection.filter': 'PASSED',
      'collection.sort': 'PASSED',
      'collection.pagination': 'PASSED',
      'cart.add_to_cart': 'PASSED',
      'cart.page_line': 'PASSED',
      'cart.persistence': 'PASSED',
      'cart.quantity': 'PASSED',
      'cart.subtotal': 'PASSED',
      'cart.free_shipping': 'PASSED',
      'cart.discount_invalid': 'PASSED',
      'cart.remove': 'PASSED',
      'cart.drawer': 'PASSED',
      'checkout.reachable': 'PASSED',
      'variant.matrix': 'PASSED',
      'variant.price': 'PASSED',
      'variant.availability': 'PASSED',
      'variant.url': 'PASSED',
      'variant.image': 'PASSED',
      'cart.empty_state': 'PASSED',
    });
    const by = (id: string) => results.find((result) => result.testId === id);
    // Navigation (P9-04): without the admin menu, the desktop menu is what the phone must reach,
    // through an accordion and two submenus that slide over the list (“Bags” only after “back”).
    expect(by('nav.mobile_reach')).toMatchObject({
      actual: 'All 5 menu items reachable',
      preconditions: '5 menu items, from the desktop header’s menu',
    });
    // A dropdown and a hover menu whose closed panel is only hidden.
    expect(by('nav.mega_menu')?.actual).toBe('All 2 submenus open');
    expect(by('nav.sticky_header')?.actual).toBe('All 2 jump targets visible');
    expect(by('nav.breadcrumbs')?.actual).toBe('2 crumbs lead where they say');
    // The collection journeys (P9-03).
    expect(by('collection.filter')).toMatchObject({
      action: 'Filter by “Shirts”',
      actual: '2 products shown, all match (checked 2)',
    });
    expect(by('collection.sort')?.actual).toBe('3 products in price order');
    expect(by('collection.pagination')?.actual).toBe('The next page added 2 products');
    expect(by('cart.add_to_cart')?.actual).toBe('item count 0 → 1; variants in cart: 41');
    // The cart page journey, step by step (P9-02).
    expect(by('cart.quantity')?.actual).toBe('1 → 2 → 1 in the cart and on the page');
    expect(by('cart.subtotal')?.actual).toBe('Shown correctly in 3 states');
    expect(by('cart.free_shipping')).toMatchObject({
      actual: 'Adds up in 3 states',
      preconditions: 'One item in the cart; free shipping from about 100.00 USD',
    });
    expect(by('cart.discount_invalid')?.actual).toMatch(
      /^“QA-INVALID-[0-9A-F]{6} isn’t a valid discount code”$/,
    );
    expect(by('cart.remove')?.actual).toBe('item count 0; 0 cart lines shown');
    expect(by('cart.drawer')?.actual).toBe('A drawer opened listing Linen Shirt');
    // A link that redirects off the store (sign-in on the platform) isn't a broken link.
    const links = results.find((result) => result.testId === 'nav.links_resolve');
    expect(links?.actual).toMatch(/ links resolve; 1 lead off the store \(not followed\)$/);
    expect(links?.details).toEqual([`leads off the store: http://${HOST}/go-away`]);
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
    // Forms (P9-05): the browser stops what the theme marks required or as an email; the contact
    // form's empty email goes to the store, which answers with its error. Nothing else got there.
    expect(by('form.newsletter_required')?.actual).toMatch(/^The browser stops it: “.+”$/);
    expect(by('form.newsletter_email')?.actual).toMatch(/^The browser stops it: “.+”$/);
    expect(by('form.contact_required')).toMatchObject({
      actual: 'Message shown: “Email can’t be blank.”',
      pageUrl: `http://${HOST}/pages/contact`,
    });
    expect(by('form.contact_email')?.actual).toMatch(/^The browser stops it: “.+”$/);
    expect(shop.formPosts).toEqual([{ formType: 'contact', email: '' }]);
    // Accessibility (P9-06): the visited pages and the home page at phone width pass axe-core.
    const a11y = by('a11y.violations');
    expect(a11y).toMatchObject({ actual: 'None', preconditions: '4 page views scanned' });
    expect(a11y?.accessibility?.rulesRun.length).toBeGreaterThan(20);
  });

  it('waits for a slow add-to-cart answer before judging the cart', async () => {
    shop.setFaults({ slowCart: true });
    try {
      const results = await run();
      expect(results.find((result) => result.testId === 'cart.add_to_cart')).toMatchObject({
        status: 'PASSED',
        actual: 'item count 0 → 1; variants in cart: 41',
      });
    } finally {
      shop.setFaults({ slowCart: false });
    }
  });

  it('reports tests the store blocked as unfinished, not as defects', async () => {
    shop.setFaults({ rateLimit: true });
    try {
      const results = await runUxTests(browser, plan, {
        proxyUrl: proxy.url,
        isAllowedHost: (host) => host === HOST,
        userAgent: 'QA-Test/1.0',
        gate: new HostGate(4),
      });
      const status = Object.fromEntries(results.map((result) => [result.testId, result.status]));
      expect(status).toEqual({
        'page.console_errors': 'ERRORED',
        'page.failed_requests': 'ERRORED',
        'a11y.violations': 'ERRORED',
        'nav.links_resolve': 'ERRORED',
        'nav.mobile_menu': 'ERRORED',
        'nav.mobile_reach': 'ERRORED',
        'nav.mega_menu': 'ERRORED',
        'nav.sticky_header': 'ERRORED',
        'nav.breadcrumbs': 'ERRORED',
        'search.results': 'ERRORED',
        'collection.filter': 'ERRORED',
        'collection.sort': 'ERRORED',
        'collection.pagination': 'ERRORED',
        'cart.add_to_cart': 'ERRORED',
        'cart.page_line': 'SKIPPED',
        'cart.persistence': 'SKIPPED',
        'cart.quantity': 'SKIPPED',
        'cart.subtotal': 'SKIPPED',
        'cart.free_shipping': 'SKIPPED',
        'cart.discount_invalid': 'SKIPPED',
        'cart.remove': 'SKIPPED',
        'cart.drawer': 'SKIPPED',
        'checkout.reachable': 'SKIPPED',
        'variant.matrix': 'ERRORED',
        'variant.price': 'ERRORED',
        'variant.availability': 'ERRORED',
        'variant.url': 'ERRORED',
        'variant.image': 'ERRORED',
        'form.newsletter_required': 'ERRORED',
        'form.newsletter_email': 'ERRORED',
        'form.contact_required': 'ERRORED',
        'form.contact_email': 'ERRORED',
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

  it('reports a throttled cart read as a blocked store, not a broken journey', async () => {
    const session = await openSession(browser, {
      viewport: DESKTOP,
      proxyUrl: proxy.url,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
    });
    shop.setFaults({ cartRateLimit: true });
    try {
      await session.page.goto(`http://${HOST}/`);
      await expect(readCart(session.page)).rejects.toMatchObject({
        name: 'StoreBlockedError',
        reason: 'rate limited, HTTP 429',
      });
    } finally {
      shop.setFaults({ cartRateLimit: false });
      await session.close();
    }
  });

  it('adds the first sampled product that is in stock', async () => {
    const results = await runUxTests(
      browser,
      {
        ...plan,
        // The first product page opens on a sold-out variant: its button is disabled.
        pages: [
          { url: `http://${HOST}/products/trail-sneaker?variant=82`, pageType: 'PRODUCT' },
          { url: `http://${HOST}/products/linen-shirt`, pageType: 'PRODUCT' },
        ],
        variantProducts: [],
      },
      { proxyUrl: proxy.url, isAllowedHost: (host) => host === HOST, userAgent: 'QA' },
    );
    expect(results.find((result) => result.testId === 'cart.add_to_cart')).toMatchObject({
      status: 'PASSED',
      pageUrl: `http://${HOST}/products/linen-shirt`,
      actual: 'item count 0 → 1; variants in cart: 41',
    });
  });

  it('fails tests whose business outcome is wrong even when clicks succeed, with their video', async () => {
    shop.setFaults({ cart: true, mobileMenu: true, search: true });
    const videoDir = await mkdtemp(join(tmpdir(), 'qa-ux-video-'));
    try {
      const results = await runUxTests(browser, plan, {
        proxyUrl: proxy.url,
        isAllowedHost: (host) => host === HOST,
        userAgent: 'QA-Test/1.0',
        videoDir,
      });
      const by = (id: string) => results.find((result) => result.testId === id);
      expect(by('cart.add_to_cart')).toMatchObject({
        status: 'FAILED',
        failureReason: 'The button responded but the cart did not change',
      });
      expect(by('nav.mobile_menu')?.status).toBe('FAILED');
      expect(by('search.results')?.status).toBe('FAILED');
      expect(by('cart.page_line')?.status).toBe('SKIPPED');
      expect(by('cart.quantity')?.status).toBe('SKIPPED');
      expect(by('cart.drawer')?.status).toBe('SKIPPED');
      expect(by('checkout.reachable')?.status).toBe('SKIPPED');
      expect(by('cart.empty_state')?.status).toBe('PASSED');
      // P9-07: failed journeys keep their recording (WebM), the others don't, nothing is left.
      const webm = (video: Buffer | null | undefined) => video?.subarray(0, 4).toString('hex');
      for (const id of ['cart.add_to_cart', 'nav.mobile_menu', 'search.results']) {
        expect(webm(by(id)?.video)).toBe(WEBM_MAGIC);
      }
      expect(by('cart.empty_state')?.video ?? null).toBeNull();
      expect(results.filter((result) => result.video).every((r) => r.status === 'FAILED')).toBe(
        true,
      );
      expect(await readdir(videoDir)).toEqual([]);
    } finally {
      shop.setFaults({ cart: false, mobileMenu: false, search: false });
      await rm(videoDir, { recursive: true, force: true });
    }
  });

  /** Just the product page and the cart: no variant journeys. */
  const cartOnly = () =>
    runUxTests(
      browser,
      {
        ...plan,
        pages: [{ url: `http://${HOST}/products/linen-shirt`, pageType: 'PRODUCT' }],
        variantProducts: [],
      },
      { proxyUrl: proxy.url, isAllowedHost: (host) => host === HOST, userAgent: 'QA' },
    );

  it('catches a dead submenu, a phone menu missing items, a wrong breadcrumb and a covering header', async () => {
    shop.setFaults({ megaMenu: true, mobileMenuItem: true, breadcrumbs: true, stickyCover: true });
    try {
      const results = await runUxTests(
        browser,
        {
          ...plan,
          pages: [
            { url: `http://${HOST}/`, pageType: 'HOME' },
            { url: `http://${HOST}/products/linen-shirt`, pageType: 'PRODUCT' },
          ],
          variantProducts: [],
          // The admin's main menu also lists a page the theme never shows.
          menu: [
            { title: 'Shop', url: '/collections/all', depth: 0, leaf: false },
            { title: 'Shop all', url: '/collections/all', depth: 1, leaf: true },
            { title: 'Linen shirt', url: '/products/linen-shirt', depth: 1, leaf: true },
            { title: 'Canvas tote', url: '/products/canvas-tote', depth: 1, leaf: true },
            { title: 'Lookbook', url: '/pages/lookbook', depth: 0, leaf: true },
          ],
        },
        { proxyUrl: proxy.url, isAllowedHost: (host) => host === HOST, userAgent: 'QA' },
      );
      const by = (id: string) => results.find((result) => result.testId === id);
      expect(by('nav.mobile_reach')).toMatchObject({
        status: 'FAILED',
        preconditions: '4 menu items, from the main menu in the store admin',
        details: [
          '“Canvas tote” (/products/canvas-tote) never appears in the menu',
          '“Lookbook” (/pages/lookbook) never appears in the menu',
        ],
      });
      expect(by('nav.mega_menu')).toMatchObject({
        status: 'FAILED',
        details: [
          '“Shop” doesn’t open (0 of 3 links shown)',
          '“Show Help menu” doesn’t open (0 of 1 links shown)',
        ],
      });
      expect(by('nav.breadcrumbs')).toMatchObject({
        status: 'FAILED',
        details: [`“All products” leads to “About us — Fixture Shop”: http://${HOST}/pages/about`],
      });
      const sticky = by('nav.sticky_header');
      expect(sticky?.status).toBe('FAILED');
      expect(sticky?.details).toEqual([
        expect.stringMatching(
          /^“Skip to content” \(#main\): \d+ px of “Fixture Shop” is under the header$/,
        ),
        expect.stringMatching(
          /^“Read our story” \(#story\): \d+ px of “Our story” is under the header$/,
        ),
      ]);
    } finally {
      shop.setFaults({
        megaMenu: false,
        mobileMenuItem: false,
        breadcrumbs: false,
        stickyCover: false,
      });
    }
  });

  it('reports accessibility barriers by rule, including what only phones show', async () => {
    shop.setFaults({ accessibility: true });
    try {
      const results = await run();
      const a11y = results.find((result) => result.testId === 'a11y.violations');
      expect(a11y).toMatchObject({
        status: 'FAILED',
        actual: '2 critical and 1 serious rules broken',
      });
      const report = a11y?.accessibility;
      expect(report?.violations.map((v) => [v.id, v.impact, v.pages])).toEqual([
        ['button-name', 'critical', ['/', '/ (mobile)']],
        ['image-alt', 'critical', ['/', '/ (mobile)']],
        ['color-contrast', 'serious', ['/', '/ (mobile)']],
      ]);
      // The phone menu's button has no name; on desktop it isn't shown.
      expect(report?.violations[0]?.nodes).toContainEqual(
        expect.objectContaining({ page: '/ (mobile)', target: '.menu-toggle' }),
      );
      expect(a11y?.details[0]).toBe(
        'critical · button-name: Buttons must have discernible text (3 elements; /, / (mobile))',
      );
    } finally {
      shop.setFaults({ accessibility: false });
    }
  });

  it('catches forms that claim success or say nothing, and sends the store nothing it could accept', async () => {
    shop.setFaults({ formErrors: true });
    shop.formPosts.length = 0;
    try {
      const results = await run();
      const by = (id: string) => results.find((result) => result.testId === id);
      for (const id of ['form.newsletter_required', 'form.newsletter_email']) {
        expect(by(id)).toMatchObject({ status: 'FAILED', actual: 'The form reported success' });
      }
      expect(by('form.contact_required')).toMatchObject({
        status: 'FAILED',
        actual: 'No message',
        failureReason: 'Nothing tells the shopper what’s missing',
      });
      expect(by('form.contact_email')).toMatchObject({
        status: 'FAILED',
        actual: 'No message',
        failureReason: 'Nothing tells the shopper the email is invalid',
      });
      // Without the theme's checks both contact submissions reached the store, which refused them.
      expect(shop.formPosts).toEqual([
        { formType: 'contact', email: '' },
        { formType: 'contact', email: 'qa-invalid-email' },
      ]);
    } finally {
      shop.setFaults({ formErrors: false });
    }
  });

  it('catches a filter that lets everything through, a wrong price sort and a repeated page', async () => {
    shop.setFaults({ collectionSort: true, collectionFilter: true, collectionPages: true });
    try {
      const results = await runUxTests(
        browser,
        {
          ...plan,
          pages: [{ url: `http://${HOST}/collections/all`, pageType: 'COLLECTION' }],
          variantProducts: [],
        },
        { proxyUrl: proxy.url, isAllowedHost: (host) => host === HOST, userAgent: 'QA' },
      );
      const by = (id: string) => results.find((result) => result.testId === id);
      expect(by('collection.filter')).toMatchObject({
        status: 'FAILED',
        details: [
          '“Canvas Tote” doesn’t match “Shirts”',
          '“Wool Beanie” doesn’t match “Shirts”',
          'Filtering by “Shirts” changed nothing (2 of 5 products match)',
        ],
      });
      expect(by('collection.sort')).toMatchObject({
        status: 'FAILED',
        details: ['“Broken Layout Tee” (30.00) is listed before “Canvas Tote” (24.00)'],
      });
      expect(by('collection.pagination')).toMatchObject({
        status: 'FAILED',
        details: [
          'The next page showed no new products',
          '“Linen Shirt” is on the first page too',
          '“Canvas Tote” is on the first page too',
          '“Wool Beanie” is on the first page too',
        ],
      });
    } finally {
      shop.setFaults({ collectionSort: false, collectionFilter: false, collectionPages: false });
    }
  });

  it('catches a stale total, wrong free-shipping math, a silent discount and a dead drawer', async () => {
    shop.setFaults({
      cartTotal: true,
      freeShipping: true,
      discountMessage: true,
      cartDrawer: true,
    });
    try {
      const results = await cartOnly();
      const by = (id: string) => results.find((result) => result.testId === id);
      expect(by('cart.quantity')?.status).toBe('PASSED');
      expect(by('cart.subtotal')).toMatchObject({
        status: 'FAILED',
        details: ['after +1: the cart totals 96.00 USD, the page shows “$48.00 USD”'],
      });
      expect(by('cart.free_shipping')).toMatchObject({
        status: 'FAILED',
        details: [
          'after +1: at 96.00 USD it asks for 52.00 USD more; 4.00 USD would reach the 100.00 USD threshold',
        ],
      });
      expect(by('cart.discount_invalid')).toMatchObject({
        status: 'FAILED',
        failureReason: 'Shoppers aren’t told their code didn’t work',
      });
      expect(by('cart.drawer')).toMatchObject({ status: 'FAILED', actual: 'Nothing opened' });
      expect(by('cart.remove')?.status).toBe('PASSED');
    } finally {
      shop.setFaults({
        cartTotal: false,
        freeShipping: false,
        discountMessage: false,
        cartDrawer: false,
      });
    }
  });

  it('catches dead quantity buttons, a dead remove button and a cart lost on the way back', async () => {
    shop.setFaults({ cartQuantity: true, cartRemove: true, cartPersistence: true });
    try {
      const results = await cartOnly();
      const by = (id: string) => results.find((result) => result.testId === id);
      expect(by('cart.page_line')?.status).toBe('PASSED');
      expect(by('cart.persistence')).toMatchObject({
        status: 'FAILED',
        actual: 'item count 1 → 0; 0 cart lines shown',
      });
      expect(by('cart.quantity')).toMatchObject({
        status: 'FAILED',
        details: ['After the “+” button: the cart has 1, the page shows 1 (expected 2)'],
      });
      expect(by('cart.remove')).toMatchObject({
        status: 'FAILED',
        failureReason: 'Removing doesn’t take the item out of the cart',
      });
      // Every cart the tests created was emptied again.
      expect([...shop.carts.values()].every((items) => items.length === 0)).toBe(true);
    } finally {
      shop.setFaults({ cartQuantity: false, cartRemove: false, cartPersistence: false });
    }
  });
});
