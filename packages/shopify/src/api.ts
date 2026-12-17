import { SHOPIFY_STORE_DOMAIN, shopDomainSchema } from '@qa/core';

/** Pinned GraphQL Admin API version (DECISIONS D-027); upgrade deliberately each quarter. */
export const SHOPIFY_API_VERSION = '2026-10';

/** Read-only scopes the platform asks for (D-005, D-027). */
export const SHOPIFY_SCOPES = [
  'read_products',
  'read_inventory',
  'read_locations',
  'read_content',
  'read_online_store_navigation',
  'read_publications',
] as const;

/** Required scopes not covered by the grant; a `write_*` grant satisfies its `read_*`. */
export function missingScopes(
  granted: readonly string[],
  required: readonly string[] = SHOPIFY_SCOPES,
): string[] {
  const have = new Set(granted.map((scope) => scope.trim()).filter(Boolean));
  return required.filter(
    (scope) => !have.has(scope) && !have.has(scope.replace(/^read_/, 'write_')),
  );
}

/** `store.myshopify.com`, or null when the value isn't a valid shop domain. */
export function normalizeShopDomain(value: string): string | null {
  const parsed = shopDomainSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Origin of the Shopify admin (a platform constant, the same for every store). */
export const SHOPIFY_ADMIN_ORIGIN = 'https://admin.shopify.com';

/** Admin sections that have a page per record, keyed by GID resource type. */
const ADMIN_PATHS: Readonly<Record<string, string>> = {
  Product: 'products',
  Collection: 'collections',
  Article: 'content/articles',
  Page: 'content/pages',
  Location: 'settings/locations',
};

/**
 * A copy of a CDN image at most `width` px wide (P8-04): Shopify's image CDN resizes on request
 * and never enlarges, so downloads stay small whatever the original's size.
 */
export function cdnImageUrl(url: string, width: number): string {
  const parsed = new URL(url);
  parsed.searchParams.set('width', String(width));
  return parsed.href;
}

/** A paused store shows its pages but takes no orders: its checkout is off. */
export const isPaused = (planName: string | null): boolean => planName?.toLowerCase() === 'paused';

/**
 * “Home page”, the collection every store starts with: themes take from it what their home page shows,
 * and nobody is meant to browse it.
 */
export const isHomePageCollection = (handle: string): boolean => handle === 'frontpage';

/** The numeric id storefront URLs use for a Shopify GID (`?variant=123`); null for other ids. */
export function storefrontId(externalId: string): string | null {
  return /^gid:\/\/shopify\/[A-Za-z]+\/(\d+)/.exec(externalId)?.[1] ?? null;
}

/**
 * Deep link into the Shopify admin for a record (`<admin>/store/<handle>/…`), or null when the
 * record type has no admin page. Variants open on their product's variant page.
 */
export function adminUrl(
  shopDomain: string,
  externalId: string,
  productExternalId?: string,
): string | null {
  const suffix = `.${SHOPIFY_STORE_DOMAIN}`;
  const store = shopDomain.toLowerCase().endsWith(suffix)
    ? shopDomain.slice(0, -suffix.length)
    : shopDomain;
  const match = /^gid:\/\/shopify\/([A-Za-z]+)\/(\d+)/.exec(externalId);
  if (!match) {
    return null;
  }
  const [, type = '', id = ''] = match;
  const base = `${SHOPIFY_ADMIN_ORIGIN}/store/${store}`;
  if (type === 'ProductVariant') {
    const product = productExternalId ? /\/(\d+)$/.exec(productExternalId)?.[1] : undefined;
    return product ? `${base}/products/${product}/variants/${id}` : null;
  }
  const path = ADMIN_PATHS[type];
  return path ? `${base}/${path}/${id}` : null;
}

/** Hosts of Shopify's own file CDN (product, collection and article images). */
export const SHOPIFY_CDN_HOSTS: readonly string[] = ['cdn.shopify.com'];

/** Platform hosts a storefront loads theme assets and fonts from (browser allow-list, P5-01). */
export const SHOPIFY_ASSET_HOSTS: readonly string[] = [
  ...SHOPIFY_CDN_HOSTS,
  'fonts.shopifycdn.com',
  'cdn.shopifycdn.net',
];
