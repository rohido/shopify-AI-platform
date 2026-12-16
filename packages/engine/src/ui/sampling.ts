import type { PageType } from '@qa/core';

export interface CrawledPage {
  url: string;
  pageType: PageType;
  depth: number;
  title: string | null;
}

export interface SampledPage {
  url: string;
  pageType: PageType;
  /** Why it was picked: crawled, a fixed template every store has, or shown by a design (P10-03). */
  source: 'CRAWL' | 'TEMPLATE' | 'DESIGN';
}

export interface SamplingOptions {
  /** Store origin, e.g. `https://demo-store.com`. */
  origin: string;
  /** Whether the site has a shop (`hasShop`), and with it a cart and a search page. */
  shop: boolean;
  perPageType: number;
  maxPages: number;
}

/** Template order: what shoppers use most is sampled first and survives the page cap. */
const TYPE_PRIORITY: PageType[] = [
  'PRODUCT',
  'COLLECTION',
  'PAGE',
  'ARTICLE',
  'BLOG',
  'COLLECTION_LIST',
  'POLICY',
  'OTHER',
];

/** Kinds of pages only a shop has. */
const SHOP_TYPES: ReadonlySet<PageType> = new Set(['PRODUCT', 'COLLECTION', 'COLLECTION_LIST']);

/** A crawl that saw less than this can't say what a site doesn't have. */
const MIN_PAGES_TO_TELL = 2;

/**
 * Whether there is a shop to walk through: the platform hosts one, or the crawl found its pages. A
 * company's website has neither, and no cart or search page to expect.
 */
export const hasShop = (pages: readonly CrawledPage[], platformHosted: boolean): boolean =>
  platformHosted ||
  pages.length < MIN_PAGES_TO_TELL ||
  pages.some(({ pageType }) => SHOP_TYPES.has(pageType));

/** A search term that should match something: the first real word of a product title. */
export function searchTermFrom(pages: readonly CrawledPage[]): string | null {
  for (const page of pages) {
    if (page.pageType !== 'PRODUCT' || !page.title) {
      continue;
    }
    const word = page.title.split(/[\s—–|:-]+/).find((part) => /^[\p{L}\p{N}]{3,}$/u.test(part));
    if (word) {
      return word.toLowerCase();
    }
  }
  return null;
}

/**
 * Picks the representative pages browser checks run on (D-020): the home page, up to
 * `perPageType` crawled pages of each template (shallowest first), plus the cart and a search
 * results page that every shop has. Pure and deterministic, so audits compare like with like.
 */
export function sampleTemplates(
  pages: readonly CrawledPage[],
  options: SamplingOptions,
): SampledPage[] {
  const origin = options.origin.replace(/\/$/, '');
  const home: SampledPage = { url: `${origin}/`, pageType: 'HOME', source: 'TEMPLATE' };
  const term = searchTermFrom(pages);
  const fixed: SampledPage[] = options.shop
    ? [
        { url: `${origin}/cart`, pageType: 'CART', source: 'TEMPLATE' },
        {
          url: `${origin}/search${term ? `?q=${encodeURIComponent(term)}` : ''}`,
          pageType: 'SEARCH',
          source: 'TEMPLATE',
        },
      ]
    : [];
  const sorted = [...pages].sort((a, b) => a.depth - b.depth || a.url.localeCompare(b.url));
  const byType = TYPE_PRIORITY.map((type) =>
    sorted
      .filter((page) => page.pageType === type)
      .slice(0, options.perPageType)
      .map((page): SampledPage => ({ url: page.url, pageType: type, source: 'CRAWL' })),
  );
  // One of each template first, then the remaining samples, so the cap keeps variety.
  const firsts = byType.flatMap((list) => list.slice(0, 1));
  const rest = byType.flatMap((list) => list.slice(1));
  const ordered = [home, ...firsts.slice(0, 2), ...fixed, ...firsts.slice(2), ...rest];
  const seen = new Set<string>();
  return ordered
    .filter((page) => {
      const key = page.url.replace(/\/$/, '');
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    })
    .slice(0, options.maxPages);
}
