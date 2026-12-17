import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCart, watchCartWrites } from '../src/cart-state.js';
import {
  AssetCache,
  type CaptureResult,
  capturePage,
  compareScreenshots,
  type EgressProxy,
  HostGate,
  isForbiddenUx,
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
import { clearCart } from '../src/ux-session.js';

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

  it('never measures a page the store blocked, and waits as long as its 429 asks', async () => {
    shop.setFaults({ rateLimit: true });
    try {
      const started = Date.now();
      // The store recovers while the capture waits out the Retry-After (1 s).
      const recovered = setTimeout(() => shop.setFaults({ rateLimit: false }), 300);
      const capture = (gate: HostGate) =>
        capturePage(browser, {
          url: `http://${HOST}/products/linen-shirt`,
          viewport: DESKTOP,
          proxyUrl: proxy.url,
          isAllowedHost: (host) => host === HOST,
          userAgent: 'QA-Test/1.0',
          gate,
        });
      const result = await capture(new HostGate());
      clearTimeout(recovered);
      expect(result.error).toBeNull();
      expect(result.layout).not.toBeNull();
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
      // A store that keeps challenging us: reported as blocked, never measured.
      shop.setFaults({ challenge: true });
      const blocked = await capture(new HostGate({ challengeCooldownsMs: [50] }));
      expect(blocked).toMatchObject({ layout: null, screenshot: null, status: 429 });
      expect(blocked.error).toBe(
        'The store’s rate limiting or bot protection blocked the page (bot protection challenge, HTTP 429); UI checks skipped',
      );
    } finally {
      shop.setFaults({ challenge: false });
      shop.setFaults({ rateLimit: false });
    }
  });

  it('gives a page up that never lets the browser go, so that nobody waits behind it', async () => {
    const gate = new HostGate();
    shop.setFaults({ frozen: true });
    try {
      const result = await capturePage(browser, {
        url: `http://${HOST}/products/linen-shirt`,
        viewport: DESKTOP,
        proxyUrl: proxy.url,
        isAllowedHost: (host) => host === HOST,
        userAgent: 'QA-Test/1.0',
        limitMs: 2_000,
        gate,
      });
      expect(result).toMatchObject({
        layout: null,
        screenshot: null,
        error: 'The page kept the browser busy for 2 seconds and was given up',
      });
    } finally {
      shop.setFaults({ frozen: false });
    }
    // Its session is over, and the browser is as good as before.
    await gate.turns.alone(async () => undefined);
    expect((await capture('/products/linen-shirt')).error).toBeNull();
  });

  it('keeps a speed measurement waiting while a session is open, and only then (S-019)', async () => {
    const gate = new HostGate();
    const options = {
      viewport: DESKTOP,
      proxyUrl: proxy.url,
      isAllowedHost: (host: string) => host === HOST,
      userAgent: 'QA-Test/1.0',
      gate,
    };
    const session = await openSession(browser, options);
    let measured = false;
    const measurement = gate.turns.alone(async () => {
      measured = true;
    });
    await session.page.goto(`http://${HOST}/`);
    expect(measured).toBe(false);
    await session.close();
    await measurement;
    expect(measured).toBe(true);
    // A session that can't open doesn't stay in line for ever.
    const unusable = { name: 'cart', value: '1', url: 'not an address' };
    await expect(openSession(browser, { ...options, cookies: [unusable] })).rejects.toThrow();
    await gate.turns.alone(async () => undefined);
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
    shop: true,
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
    const writesBefore = shop.cartWrites();
    const results = await run();
    // One cart for all its tests: add, +1, −1, a code, checkout, remove (D-054).
    expect(shop.cartWrites() - writesBefore).toBe(6);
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

  it('waits out a bot check halfway through and still judges every journey (P9-08)', async () => {
    const waits: string[] = [];
    shop.challengeFrom('/cart', 1_500);
    const results = await runUxTests(browser, plan, {
      proxyUrl: proxy.url,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
      gate: new HostGate({ challengeCooldownsMs: [2_500] }),
      wait: { onWait: (_until, kind) => waits.push(kind) },
    });
    const unjudged = results.filter((result) => result.status !== 'PASSED');
    expect(unjudged.map((result) => [result.testId, result.failureReason])).toEqual([]);
    expect(results).toHaveLength(33);
    expect(waits).toEqual(['CHALLENGE']);
    // The page that met the check, and at most what was on its way with it; no second try, and
    // the check's own script never ran.
    expect(shop.challengedRequests()).toBeLessThanOrEqual(3);
  });

  it('goes on after a bot check without repeating what it had judged', async () => {
    const changes = () => shop.requestCount('/cart/change.js');
    const before = changes();
    // The check comes with the made-up discount code, after the quantity was raised and lowered.
    shop.challengeFrom('/cart/update.js', 1_000);
    const results = await runUxTests(
      browser,
      { ...plan, pages: plan.pages.filter((page) => page.pageType === 'PRODUCT') },
      {
        proxyUrl: proxy.url,
        isAllowedHost: (host) => host === HOST,
        userAgent: 'QA-Test/1.0',
        gate: new HostGate({ challengeCooldownsMs: [1_500] }),
      },
    );
    const cart = results.filter((result) => /^(cart|checkout)\./.test(result.testId));
    expect(cart.map((result) => [result.testId, result.status])).toEqual(
      [
        'cart.add_to_cart',
        'cart.drawer',
        'cart.page_line',
        'cart.persistence',
        'cart.quantity',
        'cart.subtotal',
        'cart.free_shipping',
        'cart.discount_invalid',
        'checkout.reachable',
        'cart.remove',
        'cart.empty_state',
      ].map((id) => [id, 'PASSED']),
    );
    // +1 and −1 before the check, only the removal after it.
    expect(changes() - before).toBe(3);
    // The visitor the check stopped came back and emptied the cart it had left.
    expect([...shop.carts.values()].every((items) => items.length === 0)).toBe(true);
  });

  it('empties the cart of a journey whose page is already closed', async () => {
    const session = await openSession(browser, {
      viewport: DESKTOP,
      proxyUrl: proxy.url,
      isAllowedHost: (host) => host === HOST,
      isForbidden: isForbiddenUx,
      userAgent: 'QA-Test/1.0',
    });
    try {
      await session.page.goto(`http://${HOST}/products/linen-shirt`);
      await session.page.locator('button[name="add"]').click();
      await session.page.waitForURL('**/cart');
      expect((await readCart(session.page)).itemCount).toBe(1);
      // What a journey's deadline does to a stuck page.
      await session.page.close();
      await clearCart(session, `http://${HOST}`);
      expect([...shop.carts.values()].every((items) => items.length === 0)).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('signs every request to a store that authorized the audit, and stays one visitor (P9-09)', async () => {
    const signed = { signature: 'sig1=:c2lnbmVk:', 'signature-agent': '"https://agent.test"' };
    // Another host the page may load from (a CDN, say) never gets the store's headers.
    const cdn = 'files.test';
    const allowed = (host: string) => host === HOST || host === cdn;
    const ownProxy = await startEgressProxy({
      isAllowedHost: allowed,
      connectOverrides: {
        [HOST]: { host: shop.address, port: shop.port },
        [cdn]: { host: shop.address, port: shop.port },
      },
    });
    const session = await openSession(browser, {
      viewport: DESKTOP,
      proxyUrl: ownProxy.url,
      isAllowedHost: allowed,
      isForbidden: isForbiddenUx,
      userAgent: 'QA-Test/1.0',
      storeHeaders: { headers: signed, hosts: new Set([HOST]) },
    });
    const before = shop.signatures.length;
    try {
      const { page } = session;
      await page.goto(`http://${HOST}/products/linen-shirt`);
      await page.locator('button[name="add"]').click();
      await page.waitForURL('**/cart');
      // The cart cookie still goes along with the added headers.
      expect((await readCart(page)).itemCount).toBe(1);
      // A form the page submits (sent from the helper page) is signed too.
      const stopped = page.waitForEvent('requestfailed', (request) => request.method() === 'POST');
      await page.locator('[name="checkout"]').first().click({ noWaitAfter: true });
      await stopped;
      await clearCart(session, `http://${HOST}`);
      // So is the store's redirect after a refused submission, which Chromium follows unrouted.
      await page.goto(`http://${HOST}/pages/contact`);
      await page.locator('#ContactForm button[type="submit"]').click();
      await page.waitForURL(/form_error=blank/);
      await page.evaluate(
        (url) => fetch(url, { mode: 'no-cors' }).then(() => undefined),
        `http://${cdn}/robots.txt`,
      );
      const sent = shop.signatures.slice(before);
      expect(sent.filter((request) => request.path.includes('form_error=blank'))).toHaveLength(1);
      expect(
        sent.filter((request) => request.host === HOST && request.signature !== signed.signature),
      ).toEqual([]);
      expect(sent.filter((request) => request.host !== HOST)).toEqual([
        { host: cdn, path: '/robots.txt', signature: null },
      ]);
    } finally {
      await session.close();
      await ownProxy.close();
    }
  });

  it('doesn’t stop for an app that is over its own limit', async () => {
    const gate = new HostGate();
    const session = await openSession(browser, {
      viewport: DESKTOP,
      proxyUrl: proxy.url,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
      gate,
    });
    shop.setFaults({ appRateLimit: true });
    try {
      const answered = session.page.waitForResponse((response) => response.status() === 429);
      await session.page.goto(`http://${HOST}/`);
      expect(new URL((await answered).url()).pathname).toMatch(/^\/apps\//);
      expect(gate.blocks(HOST)).toBe(0);
    } finally {
      shop.setFaults({ appRateLimit: false });
      await session.close();
    }
  });

  it('leaves a store that keeps refusing alone and reports every test as blocked', async () => {
    shop.setFaults({ challenge: true });
    const before = shop.challengedRequests();
    try {
      const results = await runUxTests(browser, plan, {
        proxyUrl: proxy.url,
        isAllowedHost: (host) => host === HOST,
        userAgent: 'QA-Test/1.0',
        gate: new HostGate({ challengeCooldownsMs: [50, 50] }),
      });
      expect(results).toHaveLength(33);
      expect(new Set(results.map((result) => result.status))).toEqual(new Set(['ERRORED']));
      expect(results.every((result) => result.blocked)).toBe(true);
      expect(results.find((result) => result.testId === 'nav.mobile_menu')).toMatchObject({
        name: 'Mobile menu opens and lists links',
        viewport: 'mobile',
        actual: 'Blocked by the store',
        failureReason:
          'The store’s rate limiting or bot protection blocked the page (bot protection challenge)',
      });
      // One page per try (the first and one after each cool-down), then nothing for 33 tests.
      expect(shop.challengedRequests() - before).toBeLessThanOrEqual(6);
    } finally {
      shop.setFaults({ challenge: false });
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

  it('adds the first sampled product in stock, and leaves a checkout alone that is off', async () => {
    const results = await runUxTests(
      browser,
      {
        ...plan,
        checkoutOff: 'The store is paused',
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
    expect(results.find((result) => result.testId === 'checkout.reachable')).toMatchObject({
      status: 'SKIPPED',
      actual: 'The store is paused',
    });
    expect(results.find((result) => result.testId === 'cart.remove')?.status).toBe('PASSED');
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

  it('holds nothing against a store that didn’t answer a change to the cart', async () => {
    shop.setFaults({ cartChange: 'drop' });
    try {
      const results = await cartOnly();
      const by = (id: string) => results.find((result) => result.testId === id);
      for (const id of ['cart.quantity', 'cart.remove']) {
        expect(by(id), id).toMatchObject({
          status: 'ERRORED',
          blocked: false,
          failureReason: expect.stringMatching(
            /^(The store answered a change to the cart with HTTP 502|A change to the cart didn’t reach)/,
          ),
        });
      }
      // Judged without a change, so they keep their verdict.
      expect(by('cart.add_to_cart')?.status).toBe('PASSED');
      expect(by('cart.page_line')?.status).toBe('PASSED');
      expect(results.filter((result) => result.status === 'FAILED')).toEqual([]);
    } finally {
      shop.setFaults({ cartChange: false });
    }
  });

  it('notices a change to the cart that is still waiting for its answer', async () => {
    shop.setFaults({ cartChange: 'hold' });
    const session = await openSession(browser, {
      viewport: DESKTOP,
      proxyUrl: proxy.url,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA',
    });
    try {
      const { page } = session;
      const writes = watchCartWrites(page);
      await page.goto(`http://${HOST}/about`);
      const send = (path: string) =>
        page.evaluate((url) => void fetch(url, { method: 'POST', body: '{}' }), path);
      await send('/cart/clear.js');
      await page.waitForTimeout(300);
      expect(writes.unanswered()).toBeNull();
      await send('/cart/change.js');
      await page.waitForTimeout(300);
      expect(writes.unanswered()).toBe('The store didn’t answer a change to the cart in time');
    } finally {
      await session.close();
      shop.setFaults({ cartChange: false });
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
