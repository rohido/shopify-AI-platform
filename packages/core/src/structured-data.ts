/**
 * schema.org data found on a page (JSON-LD and microdata), normalized for the SEO checks (P7-01).
 * Values are kept as written in the markup (strings), so the checks can judge their format.
 */
export type StructuredSource = 'JSON_LD' | 'MICRODATA';

export interface StructuredBlock {
  source: StructuredSource;
  /** schema.org type names without the vocabulary prefix; empty when the block didn't parse. */
  types: string[];
  /** JSON parse error (JSON-LD only). */
  error: string | null;
}

export interface StructuredOffer {
  price: string | null;
  priceCurrency: string | null;
  /** schema.org ItemAvailability name (e.g. `InStock`), prefix removed. */
  availability: string | null;
  url: string | null;
  sku: string | null;
}

export interface StructuredRating {
  ratingValue: string | null;
  ratingCount: string | null;
  reviewCount: string | null;
  bestRating: string | null;
  worstRating: string | null;
}

export interface StructuredProduct {
  source: StructuredSource;
  /** `Product` or `ProductGroup`: what its variants say is folded in, pictures only if each has one. */
  type: string;
  name: string | null;
  imageCount: number;
  hasDescription: boolean;
  sku: string | null;
  gtin: string | null;
  brand: string | null;
  offers: StructuredOffer[];
  /** AggregateOffer price range, when the product declares one. */
  priceRange: {
    lowPrice: string | null;
    highPrice: string | null;
    priceCurrency: string | null;
  } | null;
  rating: StructuredRating | null;
  /** Reviews embedded in the markup. */
  reviews: number;
}

export interface StructuredBreadcrumb {
  source: StructuredSource;
  items: { position: string | null; name: string | null; url: string | null }[];
}

export interface StructuredArticle {
  source: StructuredSource;
  type: string;
  headline: string | null;
  imageCount: number;
  datePublished: string | null;
  dateModified: string | null;
  author: string | null;
}

export interface StructuredOrganization {
  source: StructuredSource;
  type: string;
  name: string | null;
  url: string | null;
  logo: string | null;
  sameAs: number;
}

export interface StructuredData {
  /** Every top-level item or block, including JSON-LD that failed to parse. */
  blocks: StructuredBlock[];
  products: StructuredProduct[];
  breadcrumbs: StructuredBreadcrumb[];
  articles: StructuredArticle[];
  organizations: StructuredOrganization[];
}

/**
 * Fingerprint of one block of a page's main text (P7-03): exact hash (8 hex), 64-bit SimHash of its
 * word shingles (16 hex) and word count — enough to strip template boilerplate and compare pages
 * without storing their text.
 */
export type ContentBlock = [hash: string, simhash: string, words: number];
