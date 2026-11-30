import type {
  StoreArticle,
  StoreBlog,
  StoreCollection,
  StoreInventoryLevel,
  StoreLocation,
  StoreMedia,
  StoreProduct,
  StoreVariant,
} from '@qa/core';

/**
 * Rich-text HTML (descriptions, article bodies) reduced to what content rules judge. Produced by
 * the HTML extractor before evaluation, so rules stay pure and parser-free.
 */
export interface HtmlFacts {
  /** Visible text, whitespace collapsed. */
  text: string;
  wordCount: number;
  headings: { level: number; text: string }[];
  /** `alt` is null when the attribute is absent ("" marks a decorative image). */
  images: { src: string | null; alt: string | null }[];
  links: { href: string; text: string }[];
}

export interface AuditVariant extends StoreVariant {
  adminUrl: string | null;
}

export interface AuditProduct extends Omit<StoreProduct, 'descriptionHtml'> {
  description: HtmlFacts;
  adminUrl: string | null;
  variants: AuditVariant[];
  media: StoreMedia[];
  /** Collections (external ids) the product is a member of. */
  collectionIds: string[];
}

export interface AuditCollection extends Omit<StoreCollection, 'descriptionHtml'> {
  description: HtmlFacts;
  adminUrl: string | null;
}

export interface AuditArticle extends Omit<StoreArticle, 'bodyHtml'> {
  body: HtmlFacts;
  adminUrl: string | null;
  blogTitle: string;
  blogHandle: string;
}

export interface AuditLocation extends StoreLocation {
  adminUrl: string | null;
}

/** Input of the Content & Store Data rules (PRD §6): one synced store snapshot. */
export interface StoreAuditInput {
  /** Where the records come from, shown on evidence (e.g. "Shopify Admin API"). */
  source: string;
  /** Hosts serving the storefront (primary + platform domain), to recognise internal links. */
  storeHosts: string[];
  products: AuditProduct[];
  locations: AuditLocation[];
  inventoryLevels: StoreInventoryLevel[];
  collections: AuditCollection[];
  blogs: StoreBlog[];
  articles: AuditArticle[];
  /** Original file sizes (bytes) of the probed image URLs; empty outside the media audit. */
  imageBytes: Readonly<Record<string, number>>;
  /** When the store data was synced (ISO), or null if unknown. */
  snapshotAt: string | null;
  /** Evaluation time (ISO); injected so rules stay deterministic. */
  now: string;
}
