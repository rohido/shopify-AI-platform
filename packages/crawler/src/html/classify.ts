import type { PageType } from '@qa/core';
import type { PageExtract } from './extract.js';

export type ClassificationSource =
  | 'SHOPIFY_ANALYTICS'
  | 'TEMPLATE_CLASS'
  | 'URL_PATTERN'
  | 'OPEN_GRAPH'
  | 'NONE';

export interface PageClassification {
  type: PageType;
  source: ClassificationSource;
}

/** ShopifyAnalytics.meta.page.pageType values (theme-independent) → our page types. */
const SHOPIFY_PAGE_TYPES: Record<string, PageType> = {
  home: 'HOME',
  product: 'PRODUCT',
  collection: 'COLLECTION',
  collections: 'COLLECTION_LIST',
  list_collections: 'COLLECTION_LIST',
  blog: 'BLOG',
  article: 'ARTICLE',
  page: 'PAGE',
  cart: 'CART',
  searchresults: 'SEARCH',
  search: 'SEARCH',
  password: 'PASSWORD',
  policy: 'POLICY',
  captcha: 'OTHER',
};

/** Market sub-folders like /en-us or /fr precede the real path on Shopify Markets stores. */
const LOCALE_PREFIX = /^\/[a-z]{2}(?:-[a-z]{2})?(?=\/|$)/i;

function classifyPath(pathname: string): PageType | null {
  const path = (pathname.replace(LOCALE_PREFIX, '') || '/').replace(/\/+$/, '') || '/';
  if (path === '/') {
    return 'HOME';
  }
  if (/^\/(?:collections\/[^/]+\/)?products\/[^/]+$/.test(path)) {
    return 'PRODUCT';
  }
  if (path === '/collections') {
    return 'COLLECTION_LIST';
  }
  if (/^\/collections\/[^/]+(?:\/[^/]+)?$/.test(path)) {
    return 'COLLECTION';
  }
  if (/^\/blogs\/[^/]+\/tagged\/[^/]+$/.test(path) || /^\/blogs\/[^/]+$/.test(path)) {
    return 'BLOG';
  }
  if (/^\/blogs\/[^/]+\/[^/]+$/.test(path)) {
    return 'ARTICLE';
  }
  if (/^\/pages\/[^/]+$/.test(path)) {
    return 'PAGE';
  }
  if (path === '/cart') {
    return 'CART';
  }
  if (path === '/search') {
    return 'SEARCH';
  }
  if (path === '/account' || path.startsWith('/account/')) {
    return 'ACCOUNT';
  }
  if (path.startsWith('/policies/')) {
    return 'POLICY';
  }
  if (path === '/password') {
    return 'PASSWORD';
  }
  return null;
}

function classifyTemplateClass(bodyClasses: readonly string[]): PageType | null {
  for (const cls of bodyClasses) {
    const template = /^template-([a-z_-]+)/.exec(cls)?.[1];
    if (template) {
      const mapped = SHOPIFY_PAGE_TYPES[template.replace(/-/g, '_')];
      if (mapped) {
        return mapped;
      }
      if (template === 'index') {
        return 'HOME';
      }
    }
  }
  return null;
}

/**
 * Most reliable signal first: Shopify's analytics metadata (present on every storefront page),
 * then the theme's `template-*` body class, the URL shape, and finally og:type.
 */
export function classifyPage(url: string, extract: PageExtract | null): PageClassification {
  const shopifyType = extract?.shopify.pageType
    ? SHOPIFY_PAGE_TYPES[extract.shopify.pageType.toLowerCase()]
    : undefined;
  if (shopifyType) {
    return { type: shopifyType, source: 'SHOPIFY_ANALYTICS' };
  }
  const templateType = extract ? classifyTemplateClass(extract.bodyClasses) : null;
  if (templateType) {
    return { type: templateType, source: 'TEMPLATE_CLASS' };
  }
  const pathType = classifyPath(new URL(url).pathname);
  if (pathType) {
    return { type: pathType, source: 'URL_PATTERN' };
  }
  if (extract?.openGraph['og:type']?.toLowerCase() === 'product') {
    return { type: 'PRODUCT', source: 'OPEN_GRAPH' };
  }
  if (extract?.openGraph['og:type']?.toLowerCase() === 'article') {
    return { type: 'ARTICLE', source: 'OPEN_GRAPH' };
  }
  return { type: 'OTHER', source: 'NONE' };
}
