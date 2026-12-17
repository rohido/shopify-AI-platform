import type { StructuredOffer, StructuredProduct } from '@qa/core';

/** What product pages say about their products, through the offers in their structured data. */

/** schema.org ItemAvailability: what a shopper can order, and what they can't. */
export const PURCHASABLE_OFFERS: ReadonlySet<string> = new Set([
  'InStock',
  'LimitedAvailability',
  'OnlineOnly',
  'PreOrder',
  'PreSale',
  'BackOrder',
  'MadeToOrder',
]);
export const UNAVAILABLE_OFFERS: ReadonlySet<string> = new Set([
  'OutOfStock',
  'SoldOut',
  'Discontinued',
]);

/** `/products/<handle>` (also collection-scoped and market-prefixed paths). */
export function productHandleOf(url: string): string | null {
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

/** A variant as offers can name it: by the id storefront URLs use, or by its SKU. */
export interface OfferedVariant {
  storefrontId: string | null;
  sku: string | null;
}

/** The variant an offer describes: by `?variant=`, then SKU, then the only variant. */
export function variantOffered<V extends OfferedVariant>(
  offer: StructuredOffer,
  variants: readonly V[],
): V | null {
  const id = variantParam(offer.url);
  if (id) {
    return variants.find((variant) => variant.storefrontId === id) ?? null;
  }
  if (offer.sku) {
    const bySku = variants.filter((variant) => variant.sku === offer.sku);
    if (bySku.length === 1) {
      return bySku[0] ?? null;
    }
  }
  return variants.length === 1 ? (variants[0] ?? null) : null;
}

/** Whether a page offered a variant to the audit, which came as one shopper from one country. */
export interface ShownOffer {
  available: boolean;
  pageUrl: string;
  /** The currency it was offered in: says which of the store's markets the audit was shown. */
  currency: string | null;
}

/**
 * What this audit's product pages said about each variant, by its platform id. Variants no page speaks
 * of are missing; one offered anywhere counts as available.
 */
export function shownOffers(
  products: readonly {
    handle: string;
    variants: readonly (OfferedVariant & { externalId: string })[];
  }[],
  pages: readonly { url: string; products: readonly StructuredProduct[] }[],
): Map<string, ShownOffer> {
  const byHandle = new Map(products.map((product) => [product.handle.toLowerCase(), product]));
  const shown = new Map<string, ShownOffer>();
  for (const page of pages) {
    const product = byHandle.get(productHandleOf(page.url) ?? '');
    for (const offer of product ? page.products.flatMap((item) => item.offers) : []) {
      const variant = variantOffered(offer, product?.variants ?? []);
      const available = PURCHASABLE_OFFERS.has(offer.availability ?? '');
      if (!variant || (!available && !UNAVAILABLE_OFFERS.has(offer.availability ?? ''))) {
        continue;
      }
      if (available || !shown.has(variant.externalId)) {
        shown.set(variant.externalId, {
          available,
          pageUrl: page.url,
          currency: offer.priceCurrency,
        });
      }
    }
  }
  return shown;
}
