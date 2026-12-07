/** Query parameters that only track marketing attribution or Shopify recommendation clicks. */
const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'dclid',
  'yclid',
  'igshid',
  'srsltid',
  'mc_cid',
  'mc_eid',
  '_ga',
  '_gl',
  '_kx',
  'oseid',
  // Shopify search/recommendation click tracking
  '_pos',
  '_sid',
  '_ss',
  '_psq',
  '_fid',
]);

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower);
}

/**
 * Canonical form used everywhere a URL is stored or compared: absolute http(s), lower-case host,
 * no fragment, no default port, no tracking parameters, parameters sorted by name.
 * Returns null for anything that isn't a crawlable http(s) URL.
 */
export function normalizeUrl(raw: string, base?: string | URL): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim(), base);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }
  url.hash = '';
  url.hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  const params = [...url.searchParams.entries()].filter(([name]) => !isTrackingParam(name));
  params.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  url.search = new URLSearchParams(params).toString();
  return url.href;
}

/**
 * De-duplication key for the crawl frontier. Shopify `?variant=` URLs render the same product page
 * (canonical points to the product), so they're crawled once; links keep their exact URL.
 */
export function crawlKey(normalizedUrl: string): string {
  const url = new URL(normalizedUrl);
  url.searchParams.delete('variant');
  return url.href;
}

/** Hostnames treated as "this site": the start host plus its www/apex twin. */
export function siteHostsFor(startUrl: string, extraHosts: readonly string[] = []): Set<string> {
  const host = new URL(startUrl).hostname.toLowerCase();
  const twin = host.startsWith('www.') ? host.slice(4) : `www.${host}`;
  return new Set([host, twin, ...extraHosts.map((h) => h.toLowerCase())]);
}

export function isInternalUrl(url: string, siteHosts: ReadonlySet<string>): boolean {
  try {
    return siteHosts.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The platform's sign-in flow (Shopify's new customer accounts): these links redirect off the
 * store to the platform's login service and start a sign-in on every request. Nothing to audit.
 */
const SIGN_IN_PATHS = /^\/(?:customer_authentication|customer_identity)(?:\/|$)/i;

export function isSignInUrl(url: string): boolean {
  try {
    return SIGN_IN_PATHS.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
