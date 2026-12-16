import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  amountsIn,
  checkProductVariants,
  currencyDecimals,
  type EgressProxy,
  gotoUnblocked,
  launchBrowser,
  openSession,
  parseProductJson,
  runUxTests,
  sameImage,
  startEgressProxy,
  type UxPlan,
} from '../src/index.js';
import { type FixtureShop, startFixtureShop } from '../src/testing/fixture-shop.js';

const HOST = 'variants.test';
const ORIGIN = `http://${HOST}`;
const DESKTOP = { name: 'desktop', width: 1440, height: 900 };
const MOBILE = { name: 'mobile', width: 390, height: 844 };
const SNEAKER = `${ORIGIN}/products/trail-sneaker`;
const LINEN = `${ORIGIN}/products/linen-shirt`;

describe('variant matrix helpers', () => {
  it('reads prices the way stores write them', () => {
    expect(amountsIn('$1,299.00')).toEqual([1299]);
    expect(amountsIn('1.299,00 €')).toEqual([1299]);
    expect(amountsIn('₹1,29,999.50')).toEqual([129999.5]);
    expect(amountsIn('¥1,200', 0)).toEqual([1200]);
    expect(amountsIn('$8')).toEqual([8]);
    expect(amountsIn('Sale price $8.00 Regular price $10.00')).toEqual([8, 10]);
  });

  it('knows how many decimals a currency has', () => {
    expect(currencyDecimals('USD')).toBe(2);
    expect(currencyDecimals('JPY')).toBe(0);
    expect(currencyDecimals('KWD')).toBe(3);
    expect(currencyDecimals(null)).toBe(2);
  });

  it('recognises a photo across sizes and CDN parameters', () => {
    expect(sameImage('/images/trail-sneaker-sand-800.png', '/images/trail-sneaker-sand.png')).toBe(
      true,
    );
    expect(sameImage('//shop.test/cdn/shop/files/Main_800x.jpg?v=1', '/s/files/1/Main.jpg')).toBe(
      true,
    );
    expect(sameImage('/cdn/shop/files/Main.jpg?v=1&width=800', '/files/Main.jpg?v=2')).toBe(true);
    expect(sameImage('/images/trail-sneaker-800.png', '/images/trail-sneaker-sand.png')).toBe(
      false,
    );
    expect(sameImage('/files/shoe-blue.jpg', '/files/shoe.jpg')).toBe(false);
    expect(sameImage(null, '/files/shoe.jpg')).toBe(false);
  });

  it('reads the platform’s product JSON', () => {
    expect(
      parseProductJson({
        title: 'Tee',
        options: [{ name: 'Size' }],
        variants: [
          { id: 1, title: 'S', options: ['S'], price: 1500, available: true, featured_image: null },
          { id: 'bad' },
        ],
      }),
    ).toEqual({
      title: 'Tee',
      options: ['Size'],
      variants: [{ id: 1, title: 'S', options: ['S'], price: 1500, available: true, image: null }],
    });
    expect(parseProductJson({ title: 'Not a product' })).toBeNull();
  });
});

describe('variant matrix on a store', () => {
  let shop: FixtureShop;
  let proxy: EgressProxy;
  let browser: Browser;
  const isAllowedHost = (host: string) => host === HOST;

  const check = async (url: string) => {
    const session = await openSession(browser, {
      viewport: DESKTOP,
      proxyUrl: proxy.url,
      isAllowedHost,
      userAgent: 'QA-Test/1.0',
    });
    try {
      return await checkProductVariants(
        session.page,
        { url, admin: null },
        {
          open: async (page, target) => {
            await gotoUnblocked(page, target, undefined);
          },
        },
      );
    } finally {
      await session.close();
    }
  };

  beforeAll(async () => {
    shop = await startFixtureShop({ publicHost: HOST });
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

  it('follows every variant picked with buttons: price, link, stock and photo', async () => {
    const result = await check(SNEAKER);
    expect(result.skipped).toBeNull();
    expect(result.rows.map((row) => [row.variant, row.checks])).toEqual([
      // Selected on load: its link is the deep-link check's.
      ['Black / 42', { price: 'PASS', url: 'NA', availability: 'PASS', image: 'PASS' }],
      ['Black / 43', { price: 'PASS', url: 'PASS', availability: 'PASS', image: 'PASS' }],
      ['Sand / 42', { price: 'PASS', url: 'PASS', availability: 'PASS', image: 'PASS' }],
    ]);
    expect(result.rows[1]?.shown?.addToCart).toBe('DISABLED');
    expect(result.rows[2]).toMatchObject({
      expected: { price: '94.00', currency: 'USD', available: true },
      shown: { price: '$94.00', url: '/products/trail-sneaker?variant=83' },
    });
    expect(result.deepLink).toEqual({
      productUrl: SNEAKER,
      variantId: 83,
      variant: 'Sand / 42',
      preselected: true,
      price: 'PASS',
    });
  });

  it('picks variants from a single dropdown too', async () => {
    const result = await check(LINEN);
    expect(result.rows.map((row) => [row.variantId, row.checks])).toEqual([
      [41, { price: 'PASS', url: 'NA', availability: 'PASS', image: 'PASS' }],
      [42, { price: 'PASS', url: 'PASS', availability: 'PASS', image: 'PASS' }],
    ]);
    expect(result.deepLink).toMatchObject({ variantId: 42, preselected: true });
  });

  it('reports each way a page fails to follow the picked variant', async () => {
    shop.setFaults({
      variantPrice: true,
      variantStock: true,
      variantUrl: true,
      variantImage: true,
    });
    try {
      const plan: UxPlan = {
        origin: ORIGIN,
        pages: [{ url: `${ORIGIN}/`, pageType: 'HOME' }],
        searchTerm: 'sneaker',
        shop: true,
        desktop: DESKTOP,
        mobile: MOBILE,
        variantProducts: [{ url: SNEAKER, admin: null }],
      };
      const results = await runUxTests(browser, plan, {
        proxyUrl: proxy.url,
        isAllowedHost,
        userAgent: 'QA',
      });
      const by = (id: string) => results.find((result) => result.testId === id);
      expect(by('variant.matrix')).toMatchObject({
        status: 'FAILED',
        actual: '2 of 3 variants and 1 of 1 links wrong',
      });
      expect(by('variant.matrix')?.matrix?.rows).toHaveLength(3);
      expect(by('variant.price')).toMatchObject({
        status: 'FAILED',
        details: ['Sand / 42 (variant 83): shows “$89.00”, expected 94.00 USD'],
      });
      expect(by('variant.availability')?.details).toEqual([
        'Black / 43 (variant 82): add to cart is enabled, but the variant is sold out',
      ]);
      expect(by('variant.url')?.details).toEqual([
        'Black / 43 (variant 82): the link stays /products/trail-sneaker (no ?variant=82)',
        'Sand / 42 (variant 83): the link stays /products/trail-sneaker (no ?variant=83)',
        '?variant=83 (Sand / 42) opens another variant',
      ]);
      expect(by('variant.image')?.details).toEqual([
        'Sand / 42 (variant 83): shows trail-sneaker-800.png, expected trail-sneaker-sand.png',
      ]);
    } finally {
      shop.setFaults({
        variantPrice: false,
        variantStock: false,
        variantUrl: false,
        variantImage: false,
      });
    }
  });
});
