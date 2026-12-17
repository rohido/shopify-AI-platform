import type {
  StructuredArticle,
  StructuredBlock,
  StructuredBreadcrumb,
  StructuredData,
  StructuredOffer,
  StructuredOrganization,
  StructuredProduct,
  StructuredRating,
  StructuredSource,
} from '@qa/core';
import type { CheerioAPI } from 'cheerio';
import { normalizeUrl } from '../url/normalize.js';

/** A parsed JSON-LD block as the page extractor sees it. */
export interface RawJsonLd {
  parsed: unknown;
  error: string | null;
}

type Node = Record<string, unknown>;
type Selection = ReturnType<CheerioAPI>;

const MAX_BLOCKS = 50;
const MAX_ITEMS = 10;
const MAX_OFFERS = 100;
const MAX_CRUMBS = 50;
const MAX_TEXT = 200;
const MAX_DEPTH = 6;

const PRODUCT_TYPES = new Set(['Product', 'ProductGroup']);
const ARTICLE_TYPES = new Set(['Article', 'BlogPosting', 'NewsArticle']);
const ORGANIZATION_TYPES = new Set([
  'Organization',
  'OnlineStore',
  'OnlineBusiness',
  'Store',
  'Corporation',
  'LocalBusiness',
]);

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const toArray = (value: unknown): unknown[] =>
  value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];

/** `https://schema.org/Product`, `schema:Product` → `Product`. */
const shortName = (value: string): string => value.trim().replace(/^.*[/#:]/, '');

const typesOf = (node: Node): string[] =>
  toArray(node['@type']).flatMap((type) =>
    typeof type === 'string' && type.trim() !== '' ? [shortName(type)] : [],
  );

/** A scalar as written (numbers become strings), clipped; objects and empty strings are null. */
function text(value: unknown): string | null {
  if (Array.isArray(value)) {
    return text(value[0]);
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (trimmed === '') {
    return null;
  }
  return trimmed.length > MAX_TEXT ? `${trimmed.slice(0, MAX_TEXT)}…` : trimmed;
}

/** A name that may be given as text or as a nested item (`{ "@type": "Brand", "name": … }`). */
function nameOf(value: unknown): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return isNode(first) ? text(first.name) : text(first);
}

function urlOf(value: unknown, pageUrl: string): string | null {
  const raw = isNode(value) ? (text(value['@id']) ?? text(value.url)) : text(value);
  return raw ? normalizeUrl(raw, pageUrl) : null;
}

const imageCount = (value: unknown): number =>
  toArray(value).filter((image) =>
    isNode(image) ? (text(image.url) ?? text(image.contentUrl)) : text(image),
  ).length;

function offerOf(node: Node, pageUrl: string, fallbackSku: string | null): StructuredOffer {
  const specification = isNode(node.priceSpecification) ? node.priceSpecification : null;
  const availability = text(node.availability);
  return {
    price: text(node.price) ?? text(specification?.price),
    priceCurrency: text(node.priceCurrency) ?? text(specification?.priceCurrency),
    availability: availability ? shortName(availability) : null,
    url: urlOf(node.url, pageUrl),
    sku: text(node.sku) ?? fallbackSku,
  };
}

/** Offers of a product: single, list, or an AggregateOffer (with or without its own list). */
function offersOf(value: unknown, pageUrl: string, fallbackSku: string | null) {
  const offers: StructuredOffer[] = [];
  let priceRange: StructuredProduct['priceRange'] = null;
  for (const node of toArray(value).filter(isNode)) {
    if (typesOf(node).includes('AggregateOffer')) {
      priceRange = {
        lowPrice: text(node.lowPrice),
        highPrice: text(node.highPrice),
        priceCurrency: text(node.priceCurrency),
      };
      for (const offer of toArray(node.offers).filter(isNode)) {
        offers.push(offerOf(offer, pageUrl, fallbackSku));
      }
    } else {
      offers.push(offerOf(node, pageUrl, fallbackSku));
    }
  }
  return { offers, priceRange };
}

function ratingOf(value: unknown): StructuredRating | null {
  if (!isNode(value)) {
    return null;
  }
  return {
    ratingValue: text(value.ratingValue),
    ratingCount: text(value.ratingCount),
    reviewCount: text(value.reviewCount),
    bestRating: text(value.bestRating),
    worstRating: text(value.worstRating),
  };
}

const gtinOf = (node: Node): string | null =>
  text(node.gtin) ??
  text(node.gtin14) ??
  text(node.gtin13) ??
  text(node.gtin12) ??
  text(node.gtin8) ??
  null;

function productOf(node: Node, source: StructuredSource, pageUrl: string): StructuredProduct {
  const types = typesOf(node);
  const own = offersOf(node.offers, pageUrl, text(node.sku));
  const offers = [...own.offers];
  let priceRange = own.priceRange;
  // ProductGroup (what Shopify prints for a product with variants): every variant is a Product with its
  // own offers and picture, often also what identifies it. The group itself may have neither.
  const variants = toArray(node.hasVariant).filter(isNode);
  for (const variant of variants) {
    const nested = offersOf(variant.offers, pageUrl, text(variant.sku));
    offers.push(...nested.offers);
    priceRange ??= nested.priceRange;
  }
  const pictures = variants.map((variant) => imageCount(variant.image));
  const allPictured = pictures.length > 0 && pictures.every((count) => count > 0);
  return {
    source,
    type: types.includes('ProductGroup') ? 'ProductGroup' : 'Product',
    name: text(node.name),
    imageCount:
      imageCount(node.image) +
      (allPictured ? pictures.reduce((total, count) => total + count, 0) : 0),
    hasDescription: [node, ...variants].some((each) => text(each.description) !== null),
    sku: text(node.sku),
    gtin: [node, ...variants].map(gtinOf).find((gtin) => gtin !== null) ?? null,
    brand: nameOf(node.brand) ?? nameOf(variants[0]?.brand),
    offers: offers.slice(0, MAX_OFFERS),
    priceRange,
    rating: ratingOf(node.aggregateRating),
    reviews: toArray(node.review).filter(isNode).length,
  };
}

function breadcrumbOf(node: Node, source: StructuredSource, pageUrl: string): StructuredBreadcrumb {
  return {
    source,
    items: toArray(node.itemListElement)
      .filter(isNode)
      .slice(0, MAX_CRUMBS)
      .map((item) => ({
        position: text(item.position),
        name: text(item.name) ?? (isNode(item.item) ? text(item.item.name) : null),
        url: urlOf(item.item ?? item.url, pageUrl),
      })),
  };
}

function articleOf(node: Node, source: StructuredSource): StructuredArticle {
  return {
    source,
    type: typesOf(node).find((type) => ARTICLE_TYPES.has(type)) ?? 'Article',
    headline: text(node.headline) ?? text(node.name),
    imageCount: imageCount(node.image),
    datePublished: text(node.datePublished),
    dateModified: text(node.dateModified),
    author: nameOf(node.author),
  };
}

function organizationOf(
  node: Node,
  source: StructuredSource,
  pageUrl: string,
): StructuredOrganization {
  return {
    source,
    type: typesOf(node).find((type) => ORGANIZATION_TYPES.has(type)) ?? 'Organization',
    name: text(node.name),
    url: urlOf(node.url, pageUrl),
    logo: isNode(node.logo)
      ? urlOf(node.logo.url ?? node.logo.contentUrl, pageUrl)
      : urlOf(node.logo, pageUrl),
    sameAs: toArray(node.sameAs).filter((value) => text(value) !== null).length,
  };
}

/** Top-level items of a JSON-LD value: arrays and `@graph` containers are flattened. */
function topNodes(value: unknown): Node[] {
  if (Array.isArray(value)) {
    return value.flatMap(topNodes);
  }
  if (!isNode(value)) {
    return [];
  }
  const graph = value['@graph'];
  if (Array.isArray(graph)) {
    return [...(typesOf(value).length > 0 ? [value] : []), ...graph.flatMap(topNodes)];
  }
  return [value];
}

/** Items a WebPage carries for its main content (`mainEntity`, `breadcrumb`). */
const embeddedNodes = (node: Node): Node[] =>
  typesOf(node).some((type) => type.endsWith('Page'))
    ? [...toArray(node.mainEntity), ...toArray(node.breadcrumb)].filter(isNode)
    : [];

// ---------- microdata ----------

function microdataValue($: CheerioAPI, element: Selection): string | null {
  const tag = (element.prop('tagName') ?? '').toString().toLowerCase();
  const content = element.attr('content');
  if (content !== undefined) {
    return content;
  }
  if (tag === 'a' || tag === 'link' || tag === 'area') {
    return element.attr('href') ?? null;
  }
  if (['img', 'audio', 'video', 'source', 'embed', 'iframe', 'track'].includes(tag)) {
    return element.attr('src') ?? null;
  }
  if (tag === 'time') {
    return element.attr('datetime') ?? element.text();
  }
  if (tag === 'data' || tag === 'meter') {
    return element.attr('value') ?? element.text();
  }
  return $(element).text();
}

/** A microdata item as a JSON-LD-like node, so both formats share one normalizer. */
function microdataNode($: CheerioAPI, item: Selection, depth: number): Node {
  const node: Node = {};
  const types = (item.attr('itemtype') ?? '').split(/\s+/).filter(Boolean);
  if (types.length > 0) {
    node['@type'] = types;
  }
  if (depth >= MAX_DEPTH) {
    return node;
  }
  const scope = item.get(0);
  item.find('[itemprop]').each((_, element) => {
    const property = $(element);
    // Only properties whose nearest enclosing item is this one.
    if (property.parent().closest('[itemscope]').get(0) !== scope) {
      return;
    }
    const value =
      property.attr('itemscope') !== undefined
        ? microdataNode($, property, depth + 1)
        : microdataValue($, property);
    for (const name of (property.attr('itemprop') ?? '').split(/\s+/).filter(Boolean)) {
      const existing = node[name];
      node[name] = existing === undefined ? value : [...toArray(existing), value];
    }
  });
  return node;
}

// ---------- entry point ----------

/** Normalizes every JSON-LD block and microdata item of a page into the P7-01 model. */
export function extractStructuredData(
  $: CheerioAPI,
  jsonLd: readonly RawJsonLd[],
  pageUrl: string,
): StructuredData {
  const data: StructuredData = {
    blocks: [],
    products: [],
    breadcrumbs: [],
    articles: [],
    organizations: [],
  };
  const take = (node: Node, source: StructuredSource, depth = 0) => {
    const types = typesOf(node);
    if (types.some((type) => PRODUCT_TYPES.has(type)) && data.products.length < MAX_ITEMS) {
      data.products.push(productOf(node, source, pageUrl));
    } else if (types.includes('BreadcrumbList') && data.breadcrumbs.length < MAX_ITEMS) {
      data.breadcrumbs.push(breadcrumbOf(node, source, pageUrl));
    } else if (types.some((type) => ARTICLE_TYPES.has(type)) && data.articles.length < MAX_ITEMS) {
      data.articles.push(articleOf(node, source));
    } else if (
      types.some((type) => ORGANIZATION_TYPES.has(type)) &&
      data.organizations.length < MAX_ITEMS
    ) {
      data.organizations.push(organizationOf(node, source, pageUrl));
    }
    if (depth === 0) {
      for (const embedded of embeddedNodes(node)) {
        take(embedded, source, 1);
      }
    }
  };
  const block = (entry: StructuredBlock) => {
    if (data.blocks.length < MAX_BLOCKS) {
      data.blocks.push(entry);
    }
  };

  for (const raw of jsonLd) {
    if (raw.error !== null) {
      block({ source: 'JSON_LD', types: [], error: raw.error });
      continue;
    }
    const nodes = topNodes(raw.parsed);
    if (nodes.length === 0) {
      block({ source: 'JSON_LD', types: [], error: null });
    }
    for (const node of nodes) {
      block({ source: 'JSON_LD', types: typesOf(node), error: null });
      take(node, 'JSON_LD');
    }
  }

  $('[itemscope]').each((_, element) => {
    const item = $(element);
    if (item.attr('itemprop') !== undefined || item.parents('[itemscope]').length > 0) {
      return;
    }
    const node = microdataNode($, item, 0);
    block({ source: 'MICRODATA', types: typesOf(node), error: null });
    take(node, 'MICRODATA');
  });
  return data;
}
