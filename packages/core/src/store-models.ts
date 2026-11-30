import type { CollectionType, InventoryPolicy, ProductStatus } from './enums.js';

/**
 * Platform-independent store data (PRD §11.5–11.7). Platform adapters (packages/shopify) map their
 * payloads into these shapes; engines and the UI only ever see these. `externalId` is the
 * platform's own identifier (a Shopify GID), kept verbatim.
 */

export interface ShopInfo {
  externalId: string;
  name: string;
  /** The platform's permanent domain, e.g. `store.myshopify.com`. */
  platformDomain: string;
  primaryDomain: string;
  primaryUrl: string;
  currencyCode: string;
  timezone: string;
  planName: string | null;
  isDevelopment: boolean;
  isPlus: boolean;
}

/** Whether an item is published on a sales channel (Online Store, POS, …). */
export interface ChannelPublication {
  channelId: string;
  channelName: string | null;
  isPublished: boolean;
  publishDate: string | null;
}

export interface StoreMetafield {
  namespace: string;
  key: string;
  type: string;
  value: string;
}

export interface StoreProduct {
  externalId: string;
  title: string;
  handle: string;
  descriptionHtml: string;
  vendor: string | null;
  productType: string | null;
  category: string | null;
  status: ProductStatus;
  tags: string[];
  publishedAt: string | null;
  onlineStoreUrl: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  totalInventory: number | null;
  tracksInventory: boolean;
  hasOnlyDefaultVariant: boolean;
  templateSuffix: string | null;
  featuredMediaId: string | null;
  createdAt: string;
  updatedAt: string;
  publications: ChannelPublication[];
  metafields: StoreMetafield[];
}

export interface StoreVariant {
  externalId: string;
  productExternalId: string;
  title: string;
  sku: string | null;
  barcode: string | null;
  /** Decimal string in the shop currency, exactly as the platform returns it. */
  price: string;
  compareAtPrice: string | null;
  taxable: boolean;
  inventoryPolicy: InventoryPolicy;
  inventoryQuantity: number | null;
  position: number;
  options: { name: string; value: string }[];
  inventoryItemId: string | null;
  inventoryTracked: boolean;
  requiresShipping: boolean;
}

export interface StoreMedia {
  externalId: string;
  productExternalId: string;
  mediaType: string;
  alt: string | null;
  status: string | null;
  url: string | null;
  width: number | null;
  height: number | null;
  position: number;
}

export interface StoreLocation {
  externalId: string;
  name: string;
  isActive: boolean;
  fulfillsOnlineOrders: boolean;
  countryCode: string | null;
  city: string | null;
}

/** Only quantity names the platform actually reports are present (PRD §11.5: preserve semantics). */
export type InventoryQuantities = Partial<
  Record<'available' | 'on_hand' | 'committed' | 'incoming', number>
>;

export interface StoreInventoryLevel {
  externalId: string;
  inventoryItemId: string;
  locationExternalId: string;
  sku: string | null;
  tracked: boolean;
  quantities: InventoryQuantities;
}

export interface StoreCollection {
  externalId: string;
  title: string;
  handle: string;
  descriptionHtml: string;
  sortOrder: string | null;
  templateSuffix: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  updatedAt: string;
  imageUrl: string | null;
  imageAlt: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  collectionType: CollectionType;
  /** Raw platform rules (legacy rule set) for later evaluation; null for manual collections. */
  rules: unknown;
  /** Member products in collection order. */
  productExternalIds: string[];
  publications: ChannelPublication[];
}

export interface StoreBlog {
  externalId: string;
  title: string;
  handle: string;
}

export interface StoreArticle {
  externalId: string;
  blogExternalId: string;
  title: string;
  handle: string;
  bodyHtml: string;
  summary: string | null;
  author: string | null;
  isPublished: boolean;
  publishedAt: string | null;
  updatedAt: string;
  tags: string[];
  imageUrl: string | null;
  imageAlt: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  /** Search-listing overrides; null means the platform falls back to the title/excerpt. */
  seoTitle: string | null;
  seoDescription: string | null;
}

export interface StorePage {
  externalId: string;
  title: string;
  handle: string;
  bodyHtml: string;
  bodySummary: string | null;
  isPublished: boolean;
  publishedAt: string | null;
  updatedAt: string;
  templateSuffix: string | null;
}

/** Entity counts of one sync (or of the current store snapshot). */
export interface StoreDataCounts {
  products: number;
  variants: number;
  media: number;
  inventoryLevels: number;
  locations: number;
  collections: number;
  blogs: number;
  articles: number;
  pages: number;
}
