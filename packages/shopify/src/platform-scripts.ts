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
