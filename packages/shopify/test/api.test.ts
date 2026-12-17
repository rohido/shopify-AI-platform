import { describe, expect, it } from 'vitest';
import { adminUrl, isHomePageCollection, isPaused, storefrontId } from '../src/index.js';

describe('the collection every store starts with', () => {
  it('is known by its handle, whatever it is called', () => {
    expect(isHomePageCollection('frontpage')).toBe(true);
    expect(isHomePageCollection('home-page')).toBe(false);
  });
});

describe('Shopify ids', () => {
  it('turn a GID into the id storefront URLs use', () => {
    expect(storefrontId('gid://shopify/ProductVariant/4242')).toBe('4242');
    expect(storefrontId('gid://shopify/Product/7?foo=bar')).toBe('7');
    expect(storefrontId('not-a-gid')).toBeNull();
  });

  it('tell a paused store by its plan', () => {
    expect([isPaused('Paused'), isPaused('Basic'), isPaused(null)]).toEqual([true, false, false]);
  });

  it('link products to the admin', () => {
    expect(adminUrl('demo.myshopify.com', 'gid://shopify/Product/7')).toBe(
      'https://admin.shopify.com/store/demo/products/7',
    );
  });
});
