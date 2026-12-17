import { z } from 'zod';

/**
 * Paths on a store's own domain where Shopify serves its platform code rather than the merchant's
 * theme (seen on real storefronts: perf kit, polyfills, wallets and storefront features under
 * `/cdn/shopifycloud/`, the web pixels manager under `/cdn/wpm/`, checkout preloads). Reading
 * them for the merchant's secrets would only cost requests (P11-02).
 */
const PLATFORM_SCRIPT_PATHS: readonly RegExp[] = [
  /^\/cdn\/shopifycloud\//,
  /^\/cdn\/wpm\//,
  /^\/checkouts\//,
  /^\/\.well-known\//,
];

/** Whether a script on the store's domain is Shopify's own code, not the theme's. */
export function isShopifyPlatformScript(url: URL): boolean {
  return PLATFORM_SCRIPT_PATHS.some((path) => path.test(url.pathname));
}

/** What Shopify prints on every page of a storefront for its own scripts. */
const FEATURES = /<script id="shopify-features"[^>]{0,200}>([^<]{0,10000})<\/script>/;
const featuresSchema = z.object({ accessToken: z.string().min(1) });

/**
 * Tokens Shopify itself puts on a storefront's page for browsers to use: its Storefront API's public one,
 * which shows up again in the checkout buttons. Nobody could take them off, and they open nothing that the page
 * doesn't show.
 */
export function publicTokensIn(html: string): string[] {
  try {
    const features = featuresSchema.safeParse(JSON.parse(FEATURES.exec(html)?.[1] ?? ''));
    return features.success ? [features.data.accessToken] : [];
  } catch {
    return [];
  }
}
