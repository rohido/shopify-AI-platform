import { describe, expect, it } from 'vitest';
import { isShopifyPlatformScript, publicTokensIn } from '../src/index.js';

const STORE = 'https://demo-store.com';

describe('isShopifyPlatformScript', () => {
  it('tells Shopify’s own code on the store’s domain from the theme’s', () => {
    for (const path of [
      '/cdn/shopifycloud/perf-kit/shopify-perf-kit-3.17.1.min.js',
      '/cdn/wpm/b1234567w12345678m.js',
      '/checkouts/internal/preloads.js?locale=en-IN',
    ]) {
      expect(isShopifyPlatformScript(new URL(`${STORE}${path}`))).toBe(true);
    }
    for (const path of [
      '/cdn/shop/t/9/assets/global.js?v=1',
      '/cdn/shop/t/9/compiled_assets/scripts.js',
      '/assets/app.js',
    ]) {
      expect(isShopifyPlatformScript(new URL(`${STORE}${path}`))).toBe(false);
    }
  });
});

describe('publicTokensIn', () => {
  const page = (features: string) =>
    `<head><script id="shopify-features" type="application/json">${features}</script></head>`;

  it('reads the token Shopify prints on every storefront page', () => {
    const features = '{"accessToken":"0f1e2d3c4b5a69788796a5b4c3d2e1f0","betas":[],"shopId":1}';
    expect(publicTokensIn(page(features))).toEqual(['0f1e2d3c4b5a69788796a5b4c3d2e1f0']);
  });

  it('finds none on other pages, or in a broken one', () => {
    expect(publicTokensIn('<head></head>')).toEqual([]);
    expect(publicTokensIn(page('{"betas":[]}'))).toEqual([]);
    expect(publicTokensIn(page('{"accessToken":'))).toEqual([]);
  });
});
