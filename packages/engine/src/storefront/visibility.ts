import type { ChannelPublication, InventoryPolicy, ProductStatus } from '@qa/core';
import { isPublishedOn } from '../content/helpers.js';

/**
 * Whether shoppers can open a record on the online store (P8-01), from its admin data. The
 * reasons are shown to merchants, so they use the admin's own words.
 */

/** The sales channel that is the storefront itself. */
export const ONLINE_STORE_CHANNEL = 'Online Store';

const STATUS_LABEL: Record<ProductStatus, string> = {
  ACTIVE: 'Active',
  DRAFT: 'Draft',
  ARCHIVED: 'Archived',
  UNLISTED: 'Unlisted',
};

export function productHiddenBecause(product: {
  status: ProductStatus;
  onlineStoreUrl: string | null;
  publications: readonly ChannelPublication[];
}): string | null {
  // Unlisted products are live: hidden from search and collections, still open by URL.
  if (product.status !== 'ACTIVE' && product.status !== 'UNLISTED') {
    return STATUS_LABEL[product.status];
  }
  const onOnlineStore =
    product.onlineStoreUrl !== null || isPublishedOn(product.publications, ONLINE_STORE_CHANNEL);
  return onOnlineStore ? null : `Not published on the ${ONLINE_STORE_CHANNEL}`;
}

export function collectionHiddenBecause(collection: {
  publications: readonly ChannelPublication[];
}): string | null {
  return isPublishedOn(collection.publications, ONLINE_STORE_CHANNEL)
    ? null
    : `Not published on the ${ONLINE_STORE_CHANNEL}`;
}

/** Pages and articles: published, unless the publish date is still ahead. */
export function contentHiddenBecause(
  entry: { isPublished: boolean; publishedAt: string | null },
  now: string,
): string | null {
  if (!entry.isPublished) {
    return entry.publishedAt && entry.publishedAt > now
      ? `Scheduled for ${entry.publishedAt.slice(0, 10)}`
      : 'Unpublished';
  }
  return entry.publishedAt && entry.publishedAt > now
    ? `Scheduled for ${entry.publishedAt.slice(0, 10)}`
    : null;
}

/** A shopper can add the variant to the cart: stock isn't tracked, overselling is on, or it's in stock. */
export const variantPurchasable = (variant: {
  inventoryTracked: boolean;
  inventoryPolicy: InventoryPolicy;
  inventoryQuantity: number | null;
}): boolean =>
  !variant.inventoryTracked ||
  variant.inventoryPolicy === 'CONTINUE' ||
  (variant.inventoryQuantity ?? 0) > 0;
