import { evidenceList } from '@qa/core';
import type { CrawlAuditInput } from '../../types.js';
import { defineRule } from '../../types.js';
import { pageRule } from '../factories.js';
import {
  canonicalOf,
  documents,
  documentUrl,
  hasNoindex,
  isIndexablePage,
  pathOf,
  sameUrl,
} from '../helpers.js';

/**
 * Shopify storefront SEO (P7-02): the URL patterns Shopify themes generate — collection-scoped
 * product URLs, `?variant=` links, paginated and filtered collections, internal search — and how
 * they must be canonicalized or kept out of the index.
 */

const seo = { module: 'SEO', category: 'SEO' } as const;

/** Optional market/locale subfolder (`/en-ca`), as Shopify Markets adds it. */
const LOCALE = '(?:/[a-z]{2}(?:-[a-z]{2})?)?';
const COLLECTION_PRODUCT = new RegExp(`^(${LOCALE})/collections/[^/]+/products/([^/]+)/?$`, 'i');
const COLLECTION_TAG = new RegExp(`^${LOCALE}/collections/([^/]+)/([^/]+)/?$`, 'i');
const COLLECTIONS_ALL = new RegExp(`^${LOCALE}/collections/all/?$`, 'i');
/** Query parameters that only filter or sort a listing (Shopify's storefront filtering). */
const FACET_PARAM = /^(filter\.|sort_by$)/;

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** The product URL a collection-scoped product URL must canonicalize to. */
function productUrlFor(url: URL): string | null {
  const match = COLLECTION_PRODUCT.exec(url.pathname);
  return match ? `${url.origin}${match[1] ?? ''}/products/${match[2]}` : null;
}

export const collectionProductCanonical = pageRule({
  ...seo,
  id: 'seo.shopify.collection_product_canonical',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Collection-scoped product URL is not canonicalized to the product',
  description:
    '`/collections/…/products/…` shows the same product as `/products/…`. Shopify themes canonicalize it to the product URL; when that is broken, every collection creates a duplicate of the product page.',
  recommendation:
    'Restore `<link rel="canonical" href="{{ canonical_url }}">` in theme.liquid, which points collection-scoped URLs to `/products/<handle>`.',
  appliesTo: (page) => {
    const url = parse(documentUrl(page));
    return url !== null && productUrlFor(url) !== null && canonicalOf(page) !== null;
  },
  check: (page) => {
    const url = parse(documentUrl(page));
    const expected = url ? productUrlFor(url) : null;
    const canonical = canonicalOf(page);
    if (!expected || !canonical || sameUrl(canonical, expected)) {
      return null;
    }
    return {
      detail: `Canonical is ${pathOf(canonical)}`,
      evidence: [
        { kind: 'url', label: 'Canonical', url: canonical },
        { kind: 'url', label: 'Expected canonical', url: expected },
      ],
    };
  },
});

export const collectionScopedLinks = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.shopify.collection_scoped_links',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'SITE',
  title: 'Internal links point to collection-scoped product URLs',
  description:
    'Links to `/collections/…/products/…` (the `within: collection` filter in themes) send crawlers to duplicate URLs and split link signals, even when they are canonicalized.',
  recommendation:
    'Link product cards to `product.url` instead of `product.url | within: collection` in the collection and search templates.',
  evaluate(input) {
    const sources = new Map<string, number>();
    let productLinks = 0;
    for (const page of documents(input)) {
      for (const link of page.links) {
        const target = link.internal ? parse(link.href) : null;
        if (!target || !/\/products\//.test(target.pathname)) {
          continue;
        }
        productLinks += 1;
        if (COLLECTION_PRODUCT.test(target.pathname)) {
          sources.set(documentUrl(page), (sources.get(documentUrl(page)) ?? 0) + 1);
        }
      }
    }
    if (productLinks === 0) {
      return { applicable: 0, findings: [] };
    }
    const total = [...sources.values()].reduce((sum, count) => sum + count, 0);
    return {
      applicable: 1,
      checked: ['collection-scoped-links'],
      findings:
        total === 0
          ? []
          : [
              {
                entityKey: 'collection-scoped-links',
                detail: `${total} of ${productLinks} product links on ${sources.size} pages`,
                evidence: [
                  evidenceList(
                    'Pages linking to collection-scoped URLs',
                    [...sources].map(([url, count]) => `${url} (${count})`),
                  ),
                ],
              },
            ],
    };
  },
});

export const variantCanonical = pageRule({
  ...seo,
  id: 'seo.shopify.variant_canonical',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Variant URL is not canonicalized to the product',
  description:
    '`?variant=` URLs show the same product page with another option preselected. Each must canonicalize to the product URL, or search engines see one duplicate per variant.',
  recommendation:
    'Keep the canonical tag at `{{ canonical_url }}` — it drops the variant parameter. Check apps or theme code that print their own canonical.',
  appliesTo: (page) =>
    (parse(documentUrl(page))?.searchParams.has('variant') ?? false) && canonicalOf(page) !== null,
  check: (page) => {
    const canonical = canonicalOf(page);
    const target = canonical ? parse(canonical) : null;
    if (!canonical || !target?.searchParams.has('variant')) {
      return null;
    }
    return {
      detail: `Canonical keeps ?variant= (${pathOf(canonical)})`,
      evidence: [{ kind: 'url', label: 'Canonical', url: canonical }],
    };
  },
});

export const paginationCanonical = pageRule({
  ...seo,
  id: 'seo.shopify.pagination_canonical',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Paginated listing page is canonicalized to page 1 or not indexable',
  description:
    'Page 2+ of a collection or blog lists different products or articles. Canonicalizing it to page 1, or noindexing it, hides those items from crawlers that follow the pagination.',
  recommendation:
    'Let each `?page=n` URL canonicalize to itself (Shopify’s `canonical_url` does) and keep it indexable.',
  appliesTo: (page) => {
    const pageNumber = Number(parse(documentUrl(page))?.searchParams.get('page'));
    return Number.isInteger(pageNumber) && pageNumber >= 2;
  },
  check: (page) => {
    const canonical = canonicalOf(page);
    if (hasNoindex(page)) {
      return { detail: 'Marked noindex', evidence: [] };
    }
    if (canonical && !sameUrl(canonical, documentUrl(page))) {
      return {
        detail: `Canonical is ${pathOf(canonical)}`,
        evidence: [{ kind: 'url', label: 'Canonical', url: canonical }],
      };
    }
    return null;
  },
});

/** A collection filtered by a tag or a parameter: its address is made by the platform, not written by anybody. */
export function isFilteredListing(url: string): boolean {
  const parsed = parse(url);
  if (!parsed) {
    return false;
  }
  const tag = COLLECTION_TAG.exec(parsed.pathname);
  return (
    (tag !== null && tag[2]?.toLowerCase() !== 'products') ||
    [...parsed.searchParams.keys()].some((key) => FACET_PARAM.test(key))
  );
}

export const facetedUrlIndexable = pageRule({
  ...seo,
  id: 'seo.shopify.faceted_url_indexable',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Filtered or sorted collection URL is indexable',
  description:
    'Tag pages (`/collections/<handle>/<tag>`) and filter/sort parameters create many near-duplicate listings. Indexing them wastes crawl budget unless a tag page is a deliberate landing page.',
  recommendation:
    'Canonicalize filtered/sorted views to the collection, or noindex them; keep only the tag pages you deliberately optimize.',
  appliesTo: (page) => isIndexablePage(page) && isFilteredListing(documentUrl(page)),
  check: (page) => {
    const url = parse(documentUrl(page));
    const params = url ? [...url.searchParams.keys()].filter((key) => FACET_PARAM.test(key)) : [];
    return {
      detail: params.length > 0 ? `Indexable with ${params.join(', ')}` : 'Indexable tag page',
      evidence: [],
    };
  },
});

export const collectionsAllIndexable = pageRule({
  ...seo,
  id: 'seo.shopify.collections_all_indexable',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: '/collections/all is indexable',
  description:
    'Shopify’s automatic “all products” collection repeats every product listing on the site. It is fine for shoppers but rarely worth indexing next to curated collections.',
  recommendation:
    'Noindex /collections/all (or redirect it to a curated catalogue collection) unless it is your main catalogue page.',
  appliesTo: (page) => {
    const url = parse(documentUrl(page));
    return url !== null && COLLECTIONS_ALL.test(url.pathname) && url.search === '';
  },
  check: (page) => (isIndexablePage(page) ? { evidence: [] } : null),
});

export const searchIndexable = pageRule({
  ...seo,
  id: 'seo.shopify.search_indexable',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Internal search results are indexable',
  description:
    'Search result pages are infinite, thin and duplicate. Shopify keeps crawlers out with robots.txt and noindex; here a search page could be fetched and carries no noindex.',
  recommendation:
    'Keep `Disallow: /search` in robots.txt.liquid and add `<meta name="robots" content="noindex">` on the search template.',
  appliesTo: (page) => page.pageType === 'SEARCH',
  check: (page) => (hasNoindex(page) ? null : { evidence: [] }),
});

const PERMANENT_REDIRECTS = new Set([301, 308]);

export const platformDomainRedirect = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.shopify.platform_domain_redirect',
  severity: 'HIGH',
  findingType: 'DEFECT',
  scope: 'SITE',
  title: 'The myshopify.com address does not redirect to the store',
  description:
    'Every Shopify store also answers on its permanent myshopify.com domain. It must permanently redirect to the primary domain, or search engines can index a second copy of the whole store.',
  recommendation:
    'In Shopify admin → Settings → Domains, set the primary domain and turn on “Redirect all traffic to this domain”.',
  evaluate(input) {
    const probe = input.platformDomain;
    if (!probe || probe.status === null) {
      return { applicable: 0, findings: [] };
    }
    const response =
      probe.status >= 300 && probe.status < 400 && probe.location
        ? `HTTP ${probe.status} → ${probe.location}`
        : `HTTP ${probe.status}`;
    const finding = (
      detail: string,
      extra: { severity?: 'MEDIUM'; findingType?: 'WARNING' } = {},
    ) => ({
      entityKey: 'platform-domain',
      detail,
      ...extra,
      evidence: [
        { kind: 'url' as const, label: 'myshopify.com address', url: probe.url },
        { kind: 'text' as const, label: 'Response', value: response },
      ],
    });
    const judged = (found: ReturnType<typeof finding> | null) => ({
      applicable: 1,
      checked: ['platform-domain'],
      findings: found ? [found] : [],
    });
    if (probe.status >= 200 && probe.status < 300) {
      return judged(finding(`Serves the store (HTTP ${probe.status}) instead of redirecting`));
    }
    const target = probe.location ? parse(new URL(probe.location, probe.url).href) : null;
    if (probe.status < 300 || probe.status >= 400 || !target) {
      // Errors and password/maintenance answers say nothing about the redirect setting.
      return { applicable: 0, findings: [] };
    }
    if (target.hostname === probe.domain) {
      return { applicable: 0, findings: [] };
    }
    if (!input.siteHosts.includes(target.hostname)) {
      return judged(finding(`Redirects to ${target.hostname}, not to this store`));
    }
    return judged(
      PERMANENT_REDIRECTS.has(probe.status)
        ? null
        : finding(`Temporary redirect (HTTP ${probe.status})`, {
            severity: 'MEDIUM',
            findingType: 'WARNING',
          }),
    );
  },
});
