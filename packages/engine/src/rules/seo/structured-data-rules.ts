import {
  type EvidenceItem,
  evidenceList,
  type StructuredData,
  type StructuredOffer,
  type StructuredProduct,
} from '@qa/core';
import type {
  AuditPage,
  CrawlAuditInput,
  Finding,
  StoreOfferProduct,
  StoreOfferVariant,
} from '../../types.js';
import { defineRule } from '../../types.js';
import { pageRule } from '../factories.js';
import { documents, documentUrl, hostOf, isIndexablePage } from '../helpers.js';

/**
 * Structured data (P7-01): schema.org Product, BreadcrumbList, Organization and Article markup
 * (JSON-LD or microdata), and product prices/availability cross-checked with the Admin catalogue.
 * Only pages search engines index as themselves are judged, so variant/collection URLs that
 * canonicalize elsewhere don't repeat their canonical's findings.
 */

const seo = { module: 'SEO', category: 'SEO' } as const;

const structured = (page: AuditPage): StructuredData | null => page.meta?.structuredData ?? null;
/** Snapshots from before P7-01 carry no structured data; those pages aren't judged. */
const judged = (page: AuditPage): boolean => structured(page) !== null && isIndexablePage(page);
const products = (page: AuditPage): StructuredProduct[] => structured(page)?.products ?? [];
const isProductPage = (page: AuditPage): boolean => page.pageType === 'PRODUCT';

const PRICE = /^\d+(\.\d+)?$/;
const CURRENCY = /^[A-Z]{3}$/;
const AVAILABILITY = new Set([
  'InStock',
  'OutOfStock',
  'SoldOut',
  'PreOrder',
  'PreSale',
  'BackOrder',
  'Discontinued',
  'InStoreOnly',
  'LimitedAvailability',
  'OnlineOnly',
  'MadeToOrder',
  'Reserved',
]);
const PURCHASABLE = new Set([
  'InStock',
  'LimitedAvailability',
  'OnlineOnly',
  'PreOrder',
  'PreSale',
  'BackOrder',
  'MadeToOrder',
]);
const UNAVAILABLE = new Set(['OutOfStock', 'SoldOut', 'Discontinued']);

const amount = (value: string | null): number | null =>
  value !== null && PRICE.test(value.trim()) ? Number(value) : null;
const number = (value: string | null): number | null => {
  const parsed = value === null ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const samePrice = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;
const label = (product: StructuredProduct, index: number): string =>
  product.name ?? `Product ${index + 1}`;
const offerLabel = (offer: StructuredOffer, index: number): string =>
  offer.sku ? `Offer ${index + 1} (${offer.sku})` : `Offer ${index + 1}`;

/** One finding listing every problem found in a page's items, or null when there are none. */
function report(problems: string[], listLabel: string): Omit<Finding, 'entityKey'> | null {
  return problems.length === 0
    ? null
    : {
        detail: problems.length === 1 ? (problems[0] ?? '') : `${problems.length} problems`,
        evidence: [evidenceList(listLabel, problems)],
      };
}

// ---------- validity ----------

export const schemaInvalidJson = pageRule({
  ...seo,
  id: 'seo.schema.invalid_json',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Structured data block is not valid JSON',
  description:
    'Search engines skip a JSON-LD block that does not parse, so the rich-result data in it is lost.',
  recommendation:
    'Fix the JSON in the theme snippet that prints it — usually a stray comma, or a product field inserted without the `json` filter.',
  appliesTo: (page) =>
    judged(page) && (structured(page)?.blocks.some((block) => block.source === 'JSON_LD') ?? false),
  check: (page) => {
    const blocks = structured(page)?.blocks.filter((block) => block.source === 'JSON_LD') ?? [];
    const errors = blocks.flatMap((block) => (block.error ? [block.error] : []));
    return errors.length === 0
      ? null
      : {
          detail: `${errors.length} of ${blocks.length} JSON-LD blocks`,
          evidence: [evidenceList('Parse errors', errors)],
        };
  },
});

export const schemaProductMissing = pageRule({
  ...seo,
  id: 'seo.schema.product_missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Product page has no Product structured data',
  description:
    'Price, availability and rating rich results need Product structured data. Shopify themes print it by default, so a missing block usually means a theme customization removed it.',
  recommendation:
    "Restore the theme's product JSON-LD (in Dawn-based themes the `structured_data` filter in the main product section) or add Product markup with name, image and offers.",
  appliesTo: (page) => judged(page) && isProductPage(page),
  check: (page) => (products(page).length > 0 ? null : { evidence: [] }),
});

function missingRequired(product: StructuredProduct): string[] {
  const missing: string[] = [];
  if (!product.name) {
    missing.push('name');
  }
  if (product.imageCount === 0) {
    missing.push('image');
  }
  const { offers, priceRange } = product;
  if (offers.length === 0 && !priceRange) {
    missing.push('offers');
  } else if (offers.length === 0 && priceRange) {
    if (!priceRange.lowPrice) {
      missing.push('offers.lowPrice');
    }
    if (!priceRange.priceCurrency) {
      missing.push('offers.priceCurrency');
    }
  } else {
    if (offers.some((offer) => offer.price === null)) {
      missing.push('offers.price');
    }
    if (offers.some((offer) => offer.priceCurrency === null)) {
      missing.push('offers.priceCurrency');
    }
  }
  return missing;
}

export const schemaProductIncomplete = pageRule({
  ...seo,
  id: 'seo.schema.product_incomplete',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Product structured data lacks required properties',
  description:
    'Without a name, an image and offers with price and currency, the product is not eligible for product rich results or free merchant listings.',
  recommendation:
    'Output name, image and an Offer with price and priceCurrency for every product (Shopify: the product JSON-LD in the theme).',
  appliesTo: (page) => judged(page) && products(page).length > 0,
  check: (page) =>
    report(
      products(page).flatMap((product, index) => {
        const missing = missingRequired(product);
        return missing.length > 0
          ? [`${label(product, index)}: missing ${missing.join(', ')}`]
          : [];
      }),
      'Missing properties',
    ),
});

export const schemaProductRecommended = pageRule({
  ...seo,
  id: 'seo.schema.product_recommended',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Product structured data lacks recommended properties',
  description:
    'Availability, brand, a product identifier (SKU or GTIN) and a description make listings richer and easier to match with shopping results. They are optional.',
  recommendation:
    'Add availability to each offer, the brand (vendor), the SKU or barcode, and the description.',
  appliesTo: (page) => judged(page) && products(page).length > 0,
  check: (page) =>
    report(
      products(page).flatMap((product, index) => {
        const missing: string[] = [];
        if (product.offers.length > 0 && product.offers.some((offer) => !offer.availability)) {
          missing.push('availability');
        }
        if (!product.brand) {
          missing.push('brand');
        }
        const identified =
          product.sku || product.gtin || product.offers.some((offer) => offer.sku !== null);
        if (!identified) {
          missing.push('sku or gtin');
        }
        if (!product.hasDescription) {
          missing.push('description');
        }
        return missing.length > 0 ? [`${label(product, index)}: no ${missing.join(', ')}`] : [];
      }),
      'Missing recommended properties',
    ),
});

export const schemaOfferInvalid = pageRule({
  ...seo,
  id: 'seo.schema.offer_invalid',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Product offer values are malformed',
  description:
    'Prices must be plain numbers with a dot as decimal separator (no currency symbol), currencies three-letter ISO 4217 codes and availability a schema.org value — otherwise search engines discard the offer.',
  recommendation:
    'Print the price with a money filter that has no currency symbol or thousands separator (e.g. `| money_without_currency | remove: ","`), the shop currency code, and a schema.org availability URL.',
  appliesTo: (page) =>
    judged(page) &&
    products(page).some((product) => product.offers.length > 0 || product.priceRange !== null),
  check: (page) =>
    report(
      products(page).flatMap((product, productIndex) => {
        const problems = product.offers.flatMap((offer, index) => {
          const where = `${label(product, productIndex)} · ${offerLabel(offer, index)}`;
          const found: string[] = [];
          if (offer.price !== null && amount(offer.price) === null) {
            found.push(`${where}: price “${offer.price}” is not a plain number`);
          }
          if (offer.priceCurrency !== null && !CURRENCY.test(offer.priceCurrency)) {
            found.push(`${where}: currency “${offer.priceCurrency}” is not an ISO 4217 code`);
          }
          if (offer.availability !== null && !AVAILABILITY.has(offer.availability)) {
            found.push(`${where}: availability “${offer.availability}” is not a schema.org value`);
          }
          return found;
        });
        const range = product.priceRange;
        if (range) {
          const low = amount(range.lowPrice);
          const high = amount(range.highPrice);
          if (range.lowPrice !== null && low === null) {
            problems.push(
              `${label(product, productIndex)}: lowPrice “${range.lowPrice}” is not a plain number`,
            );
          }
          if (low !== null && high !== null && low > high) {
            problems.push(
              `${label(product, productIndex)}: lowPrice ${range.lowPrice} is above highPrice ${range.highPrice}`,
            );
          }
        }
        return problems;
      }),
      'Malformed values',
    ),
});

export const schemaRatingInvalid = pageRule({
  ...seo,
  id: 'seo.schema.rating_invalid',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Product rating markup is inconsistent',
  description:
    'A rating must be a number inside its scale (1–5 unless stated) with a positive rating or review count, and the count can’t be lower than the reviews shown. Inconsistent ratings are ignored — and can be treated as misleading.',
  recommendation:
    'Fix the review app’s structured data: print the real average, the scale and the number of reviews behind it.',
  appliesTo: (page) => judged(page) && products(page).some((product) => product.rating !== null),
  check: (page) =>
    report(
      products(page).flatMap((product, index) => {
        const rating = product.rating;
        if (!rating) {
          return [];
        }
        const where = label(product, index);
        const problems: string[] = [];
        const value = number(rating.ratingValue);
        const best = number(rating.bestRating) ?? 5;
        const worst = number(rating.worstRating) ?? 1;
        if (value === null) {
          problems.push(`${where}: ratingValue “${rating.ratingValue ?? ''}” is not a number`);
        } else if (value < worst || value > best) {
          problems.push(`${where}: rating ${value} is outside ${worst}–${best}`);
        }
        const reviewCount = number(rating.reviewCount);
        const count = number(rating.ratingCount) ?? reviewCount;
        if (count === null || count <= 0) {
          problems.push(`${where}: no positive ratingCount or reviewCount`);
        } else if (reviewCount !== null && product.reviews > reviewCount) {
          problems.push(
            `${where}: reviewCount ${reviewCount} is lower than the ${product.reviews} reviews in the markup`,
          );
        }
        return problems;
      }),
      'Rating problems',
    ),
});

export const schemaBreadcrumbInvalid = pageRule({
  ...seo,
  id: 'seo.schema.breadcrumb_invalid',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Breadcrumb structured data is invalid',
  description:
    'Breadcrumb positions must count 1, 2, 3… in order, every step but the last needs a URL on this site, and those URLs must work. Otherwise the breadcrumb trail is dropped from search results.',
  recommendation:
    'Fix the breadcrumb snippet: consecutive positions, an `item` URL for each step except the current page, and links to live pages.',
  appliesTo: (page) => judged(page) && (structured(page)?.breadcrumbs.length ?? 0) > 0,
  check: (page, input) => {
    const statusOf = new Map(
      input.pages.map((candidate) => [documentUrl(candidate), candidate.status] as const),
    );
    for (const candidate of input.pages) {
      statusOf.set(candidate.url, candidate.status);
    }
    const hosts = new Set(input.siteHosts);
    const problems = (structured(page)?.breadcrumbs ?? []).flatMap((list) =>
      list.items.flatMap((item, index) => {
        const step = `Step ${index + 1}${item.name ? ` “${item.name}”` : ''}`;
        const found: string[] = [];
        if (number(item.position) !== index + 1) {
          found.push(`${step}: position ${item.position ?? 'missing'}, expected ${index + 1}`);
        }
        if (item.url === null) {
          if (index < list.items.length - 1) {
            found.push(`${step}: no URL`);
          }
          return found;
        }
        const host = hostOf(item.url);
        if (host === null || !hosts.has(host)) {
          found.push(`${step}: ${item.url} is not on this site`);
          return found;
        }
        const status = statusOf.get(item.url);
        if (typeof status === 'number' && status >= 400) {
          found.push(`${step}: ${item.url} returns HTTP ${status}`);
        }
        return found;
      }),
    );
    return report(problems, 'Breadcrumb problems');
  },
});

export const schemaOrganizationMissing = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.schema.organization_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'SITE',
  title: 'No Organization structured data',
  description:
    'Organization (or OnlineStore) markup with name, logo and social profiles helps search engines show the brand panel and logo. Optional, but cheap to add.',
  recommendation:
    'Add Organization JSON-LD to the home page (Shopify themes often print it from the logo and social settings).',
  evaluate(input) {
    const judgedPages = documents(input).filter((page) => structured(page) !== null);
    const home = judgedPages.find((page) => {
      try {
        return new URL(documentUrl(page)).pathname === '/';
      } catch {
        return false;
      }
    });
    if (!home) {
      return { applicable: 0, findings: [] };
    }
    const found = judgedPages.some((page) => (structured(page)?.organizations.length ?? 0) > 0);
    return {
      applicable: 1,
      checked: ['organization'],
      findings: found
        ? []
        : [
            {
              entityKey: 'organization',
              pageUrl: documentUrl(home),
              evidence: [{ kind: 'url', label: 'Home page', url: documentUrl(home) }],
            },
          ],
    };
  },
});

export const schemaArticleIncomplete = pageRule({
  ...seo,
  id: 'seo.schema.article_incomplete',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Article structured data is missing or incomplete',
  description:
    'Article markup with headline, image, publish date and author helps blog posts appear with a thumbnail and date in search results.',
  recommendation:
    'Print Article (or BlogPosting) JSON-LD on article pages with headline, image, datePublished and author.',
  appliesTo: (page) => judged(page) && page.pageType === 'ARTICLE',
  check: (page) => {
    const articles = structured(page)?.articles ?? [];
    if (articles.length === 0) {
      return { detail: 'No Article structured data', evidence: [] };
    }
    return report(
      articles.flatMap((article) => {
        const missing = [
          article.headline ? null : 'headline',
          article.imageCount > 0 ? null : 'image',
          article.datePublished ? null : 'datePublished',
          article.author ? null : 'author',
        ].filter((value): value is string => value !== null);
        return missing.length > 0 ? [`${article.type}: missing ${missing.join(', ')}`] : [];
      }),
      'Missing properties',
    );
  },
});

// ---------- cross-check with the Admin catalogue ----------

/** `/products/<handle>` (also collection-scoped and market-prefixed paths). */
function handleOf(url: string): string | null {
  try {
    const match = /\/products\/([^/]+)\/?$/.exec(new URL(url).pathname);
    return match?.[1] ? decodeURIComponent(match[1]).toLowerCase() : null;
  } catch {
    return null;
  }
}

function variantParam(url: string | null): string | null {
  if (!url) {
    return null;
  }
  try {
    return new URL(url).searchParams.get('variant');
  } catch {
    return null;
  }
}

/** The Admin variant an offer describes: by `?variant=`, then SKU, then the only variant. */
function variantFor(offer: StructuredOffer, product: StoreOfferProduct): StoreOfferVariant | null {
  const id = variantParam(offer.url);
  if (id) {
    return product.variants.find((variant) => variant.storefrontId === id) ?? null;
  }
  if (offer.sku) {
    const bySku = product.variants.filter((variant) => variant.sku === offer.sku);
    if (bySku.length === 1) {
      return bySku[0] ?? null;
    }
  }
  return product.variants.length === 1 ? (product.variants[0] ?? null) : null;
}

interface Comparison {
  page: AuditPage;
  admin: StoreOfferProduct;
  items: StructuredProduct[];
}

/** Product pages whose handle matches a synced product, with their Product items. */
function comparisons(input: CrawlAuditInput): Comparison[] {
  const store = input.store;
  if (!store) {
    return [];
  }
  const byHandle = new Map(
    store.products.map((product) => [product.handle.toLowerCase(), product]),
  );
  return documents(input).flatMap((page) => {
    if (!judged(page) || !isProductPage(page) || products(page).length === 0) {
      return [];
    }
    const handle = handleOf(documentUrl(page));
    const admin = handle ? byHandle.get(handle) : undefined;
    return admin ? [{ page, admin, items: products(page) }] : [];
  });
}

const priceList = (product: StoreOfferProduct, currency: string): string => {
  const prices = [...new Set(product.variants.map((variant) => variant.price))].sort(
    (a, b) => Number(a) - Number(b),
  );
  const shown =
    prices.length > 1 ? `${prices[0]}–${prices[prices.length - 1]}` : (prices[0] ?? 'none');
  return `${shown} ${currency}`;
};

function adminRecord(
  product: StoreOfferProduct,
  fields: { name: string; value: string }[],
): EvidenceItem {
  return {
    kind: 'record',
    label: 'Product in the store admin',
    source: 'Store admin API',
    externalId: product.externalId,
    adminUrl: product.adminUrl,
    fields: [{ name: 'Title', value: product.title }, ...fields],
  };
}

function crossCheckRule(spec: {
  id: string;
  severity: 'HIGH' | 'MEDIUM';
  title: string;
  description: string;
  recommendation: string;
  /** Mismatch rows `[variant, page, admin]` for one page, or null when not comparable. */
  compare: (comparison: Comparison, currency: string) => string[][] | null;
  adminFields: (product: StoreOfferProduct, currency: string) => { name: string; value: string }[];
}) {
  return defineRule<CrawlAuditInput>({
    ...seo,
    id: spec.id,
    severity: spec.severity,
    findingType: 'DEFECT',
    scope: 'PAGE',
    title: spec.title,
    description: spec.description,
    recommendation: spec.recommendation,
    evaluate(input) {
      const currency = input.store?.currency ?? '';
      const checked: string[] = [];
      const findings: Finding[] = [];
      for (const comparison of comparisons(input)) {
        const rows = spec.compare(comparison, currency);
        if (rows === null) {
          continue;
        }
        const url = documentUrl(comparison.page);
        checked.push(url);
        if (rows.length > 0) {
          findings.push({
            entityKey: url,
            pageUrl: url,
            detail:
              rows.length === 1
                ? `${rows[0]?.[0]}: page ${rows[0]?.[1]}, admin ${rows[0]?.[2]}`
                : `${rows.length} offers differ`,
            evidence: [
              { kind: 'url', label: 'Page', url },
              {
                kind: 'table',
                label: 'Structured data vs store admin',
                columns: ['Variant', 'Page says', 'Store admin'],
                rows,
              },
              adminRecord(comparison.admin, spec.adminFields(comparison.admin, currency)),
            ],
          });
        }
      }
      return { applicable: checked.length, checked, findings };
    },
  });
}

export const schemaPriceMismatch = crossCheckRule({
  id: 'seo.schema.price_mismatch',
  severity: 'HIGH',
  title: 'Structured data price differs from the store admin',
  description:
    'The price in the product’s structured data must match the real price. Search engines show it in results and shopping listings, and disapprove products whose markup and page disagree.',
  recommendation:
    'Make the theme print each variant’s current price (no hard-coded or cached values; check apps that inject their own product markup).',
  adminFields: (product, currency) => [{ name: 'Prices', value: priceList(product, currency) }],
  compare({ admin, items }, currency) {
    const rows: string[][] = [];
    let comparable = 0;
    const prices = admin.variants.map((variant) => Number(variant.price));
    for (const item of items) {
      for (const offer of item.offers) {
        const value = amount(offer.price);
        if (value === null || offer.priceCurrency !== currency) {
          continue;
        }
        comparable += 1;
        const variant = variantFor(offer, admin);
        if (variant) {
          if (!samePrice(value, Number(variant.price))) {
            rows.push([
              variant.title,
              `${offer.price} ${currency}`,
              `${variant.price} ${currency}`,
            ]);
          }
        } else if (!prices.some((price) => samePrice(value, price))) {
          rows.push([
            offer.sku ?? 'Unmatched offer',
            `${offer.price} ${currency}`,
            priceList(admin, currency),
          ]);
        }
      }
      const range = item.priceRange;
      const low = amount(range?.lowPrice ?? null);
      const high = amount(range?.highPrice ?? null);
      if (range && range.priceCurrency === currency && low !== null && prices.length > 0) {
        comparable += 1;
        const min = Math.min(...prices);
        const max = Math.max(...prices);
        if (!samePrice(low, min) || (high !== null && !samePrice(high, max))) {
          rows.push([
            'Price range',
            `${range.lowPrice}${range.highPrice ? `–${range.highPrice}` : ''} ${currency}`,
            priceList(admin, currency),
          ]);
        }
      }
    }
    return comparable > 0 ? rows : null;
  },
});

type AdminStock = 'ALWAYS' | 'IN_STOCK' | 'SOLD_OUT';

const stockOf = (variant: StoreOfferVariant): AdminStock =>
  !variant.inventoryTracked || variant.inventoryPolicy === 'CONTINUE'
    ? 'ALWAYS'
    : (variant.inventoryQuantity ?? 0) > 0
      ? 'IN_STOCK'
      : 'SOLD_OUT';

const STOCK_LABEL: Record<AdminStock, string> = {
  ALWAYS: 'always purchasable (not tracked or overselling allowed)',
  IN_STOCK: 'in stock',
  SOLD_OUT: 'sold out',
};

/** Only definite contradictions: stock at locations that can't ship may legitimately read "sold out". */
function contradicts(availability: string, stock: AdminStock): boolean {
  return (
    (PURCHASABLE.has(availability) && stock === 'SOLD_OUT') ||
    (UNAVAILABLE.has(availability) && stock === 'ALWAYS')
  );
}

export const schemaAvailabilityMismatch = crossCheckRule({
  id: 'seo.schema.availability_mismatch',
  severity: 'MEDIUM',
  title: 'Structured data availability contradicts the store admin',
  description:
    'Markup saying “in stock” for a sold-out product (or the reverse) sends shoppers to products they can’t buy, and shopping listings get disapproved. Only definite contradictions are flagged.',
  recommendation:
    'Print each variant’s live availability (`variant.available` in Liquid) instead of a fixed value.',
  adminFields: (product) => [
    {
      name: 'Inventory',
      value: product.variants
        .map((variant) => `${variant.title}: ${STOCK_LABEL[stockOf(variant)]}`)
        .join('; '),
    },
  ],
  compare({ admin, items }) {
    const rows: string[][] = [];
    let comparable = 0;
    const stocks = admin.variants.map(stockOf);
    for (const item of items) {
      for (const offer of item.offers) {
        const availability = offer.availability;
        if (!availability || !AVAILABILITY.has(availability) || stocks.length === 0) {
          continue;
        }
        comparable += 1;
        const variant = variantFor(offer, admin);
        if (variant) {
          const stock = stockOf(variant);
          if (contradicts(availability, stock)) {
            rows.push([variant.title, availability, STOCK_LABEL[stock]]);
          }
        } else if (stocks.every((stock) => contradicts(availability, stock))) {
          rows.push([
            offer.sku ?? 'Every variant',
            availability,
            STOCK_LABEL[stocks[0] ?? 'SOLD_OUT'],
          ]);
        }
      }
    }
    return comparable > 0 ? rows : null;
  },
});
