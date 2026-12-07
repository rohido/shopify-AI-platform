import { describe, expect, it } from 'vitest';
import { AssetCache, type CachedResponse, isCacheableAsset } from '../src/index.js';

const asset = (size = 10): CachedResponse => ({
  status: 200,
  headers: { 'content-type': 'text/css' },
  body: Buffer.alloc(size, 1),
});

describe('asset cache', () => {
  it('loads a file once and shares it, also between requests in flight', async () => {
    const cache = new AssetCache();
    let loads = 0;
    const load = async () => {
      loads += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return asset();
    };
    const url = 'https://shop.test/cdn/shop/t/1/assets/base.css?v=1';
    await Promise.all([cache.get(url, load), cache.get(url, load), cache.get(url, load)]);
    expect(await cache.get(url, load)).toMatchObject({ status: 200 });
    expect(loads).toBe(1);
  });

  it('keeps nothing a load declined, and forgets expired files', async () => {
    const cache = new AssetCache(1024, 50);
    let loads = 0;
    const url = 'https://shop.test/cdn/shop/files/a.png';
    await cache.get(url, async () => {
      loads += 1;
      return null;
    });
    expect(cache.size).toBe(0);
    await cache.get(url, async () => {
      loads += 1;
      return asset();
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await cache.get(url, async () => {
      loads += 1;
      return asset();
    });
    expect(loads).toBe(3);
  });

  it('drops the least recently used files beyond its size', async () => {
    const cache = new AssetCache(1000);
    const load = (size: number) => async () => asset(size);
    for (let index = 0; index < 11; index += 1) {
      await cache.get(`https://shop.test/cdn/${index}`, load(90));
    }
    // Using file 0 again makes file 1 the least recently used; the 12th file pushes it out.
    await cache.get('https://shop.test/cdn/0', load(90));
    await cache.get('https://shop.test/cdn/11', load(90));
    expect(cache.size).toBe(11);
    let reloaded = false;
    const watch = async () => {
      reloaded = true;
      return asset(90);
    };
    await cache.get('https://shop.test/cdn/0', watch);
    expect(reloaded).toBe(false);
    await cache.get('https://shop.test/cdn/1', watch);
    expect(reloaded).toBe(true);
    // A file over a tenth of the cache is never stored.
    const before = cache.size;
    await cache.get('https://shop.test/cdn/big', load(200));
    expect(cache.size).toBe(before);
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
