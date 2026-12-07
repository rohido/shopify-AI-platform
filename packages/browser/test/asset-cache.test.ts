import { describe, expect, it } from 'vitest';
import { AssetCache, type CachedResponse, isCacheableAsset } from '../src/index.js';

const asset = (size = 10): CachedResponse => ({
  status: 200,
  headers: { 'content-type': 'text/css' },
  body: Buffer.alloc(size, 1),
});

describe('asset cache', () => {
  it('keeps a copy until it expires', async () => {
    const cache = new AssetCache(1024, 50);
    const url = 'https://shop.test/cdn/shop/t/1/assets/base.css?v=1';
    expect(cache.peek(url)).toBeNull();
    cache.put(url, asset());
    expect(cache.peek(url)).toMatchObject({ status: 200 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(cache.peek(url)).toBeNull();
    expect(cache.size).toBe(0);
  });

  it('drops the least recently used files beyond its size', () => {
    const cache = new AssetCache(1000);
    for (let index = 0; index < 11; index += 1) {
      cache.put(`https://shop.test/cdn/${index}`, asset(90));
    }
    // Using file 0 again makes file 1 the least recently used; the 12th file pushes it out.
    expect(cache.peek('https://shop.test/cdn/0')).not.toBeNull();
    cache.put('https://shop.test/cdn/11', asset(90));
    expect(cache.size).toBe(11);
    expect(cache.peek('https://shop.test/cdn/0')).not.toBeNull();
    expect(cache.peek('https://shop.test/cdn/1')).toBeNull();
    // A file over a tenth of the cache is never stored.
    cache.put('https://shop.test/cdn/big', asset(200));
    expect(cache.peek('https://shop.test/cdn/big')).toBeNull();
  });

  it('caches only the platform CDN’s static files', () => {
    expect(isCacheableAsset(new URL('https://shop.test/cdn/shop/t/1/assets/a.js'), 'GET')).toBe(
      true,
    );
    expect(isCacheableAsset(new URL('https://cdn.shopify.com/s/files/1/a.png'), 'GET')).toBe(true);
    expect(isCacheableAsset(new URL('https://shop.test/cdn/shop/t/1/assets/a.js'), 'POST')).toBe(
      false,
    );
    expect(isCacheableAsset(new URL('https://shop.test/products/tee'), 'GET')).toBe(false);
    expect(isCacheableAsset(new URL('https://shop.test/cart.js'), 'GET')).toBe(false);
  });
});
