import { describe, expect, it } from 'vitest';
import { isShopifyPlatformScript } from '../src/index.js';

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
