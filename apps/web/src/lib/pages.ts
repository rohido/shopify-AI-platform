import type { PageType } from '@qa/core';

export const PAGE_TYPE_LABELS: Record<PageType, string> = {
  HOME: 'Home',
  PRODUCT: 'Product',
  COLLECTION: 'Collection',
  COLLECTION_LIST: 'Collection list',
  BLOG: 'Blog',
  ARTICLE: 'Article',
  PAGE: 'Page',
  CART: 'Cart',
  SEARCH: 'Search',
  ACCOUNT: 'Account',
  POLICY: 'Policy',
  PASSWORD: 'Password',
  OTHER: 'Other',
};

/** Tailwind classes for an HTTP status (null = no response). */
export function statusTone(status: number | null): string {
  if (status === null) {
    return 'bg-muted text-muted-foreground';
  }
  if (status < 300) {
    return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  }
  if (status < 400) {
    return 'bg-sky-500/10 text-sky-700 dark:text-sky-300';
  }
  return 'bg-destructive/10 text-destructive';
}

/** Path + query of a URL for compact tables. */
export function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return url;
  }
}
