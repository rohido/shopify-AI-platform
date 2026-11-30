import { createSafeFetcher, type SafeFetcher } from '@qa/crawler';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type CaptureResult,
  capturePage,
  compareScreenshots,
  launchBrowser,
  openSession,
  thumbnail,
  toWebp,
} from '../src/index.js';
import { type FixtureShop, startFixtureShop } from '../src/testing/fixture-shop.js';

const HOST = 'shop.test';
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
    shop = await startFixtureShop({ publicHost: HOST });
    fetcher = createSafeFetcher({
      userAgent: 'QA-Test/1.0',
      retries: 0,
      maxBodyBytes: 15 * 1024 * 1024,
      connectOverrides: { [HOST]: { host: '127.0.0.1', port: shop.port } },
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
      expect(result.log.blockedRequests).toEqual([]);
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
      url: 'http://elsewhere.test/',
      viewport: DESKTOP,
      fetcher,
      isAllowedHost: (host) => host === HOST,
      userAgent: 'QA-Test/1.0',
    });
    expect(blocked.error).not.toBeNull();
    expect(blocked.log.blockedRequests).toEqual([
      { url: 'http://elsewhere.test/', reason: 'NOT_ALLOWED' },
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
