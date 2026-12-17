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
import type { ContentIssue } from '../ai/content-quality.js';
import type { ShownOffer } from '../storefront/offers.js';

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

/** What was measured on a downloaded copy of an image (P8-04); see `imageSignals` in @qa/browser. */
export interface ImageAnalysis {
  width: number;
  height: number;
  format: string | null;
  /** Pixels its crispest edges take, at a fixed width; null when the copy is too small or has too few. */
  edgeWidth: number | null;
  /** 64-bit difference hash, 16 hex digits. */
  hash: string;
  /** 4×4 colour thumbnail, 48 RGB values. */
  colors: number[];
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
  /** Downloaded and measured images by URL (P8-04, a sample); empty outside the media audit. */
  imageSignals: Readonly<Record<string, ImageAnalysis>>;
  /** What the store's pages say about a variant's stock, by its id; absent outside the inventory audit. */
  shownOffers?: ReadonlyMap<string, ShownOffer>;
  /** The AI content review of this audit (P12-03); null/absent outside it or without AI. */
  contentReviews?: ContentReviews | null;
  /** When the store data was synced (ISO), or null if unknown. */
  snapshotAt: string | null;
  /** Evaluation time (ISO); injected so rules stay deterministic. */
  now: string;
}

/** One product description or article the AI reviewed this audit (P12-03). */
export interface ContentReview {
  kind: 'PRODUCT' | 'ARTICLE';
  externalId: string;
  /** Issues whose quotes the text backs up (`verifiedContentIssues`). */
  issues: ContentIssue[];
  model: string;
  /** Answered from the result cache: the text hasn't changed since it was reviewed. */
  cached: boolean;
}

export interface ContentReviews {
  reviews: ContentReview[];
  /** Texts left unreviewed this audit, by reason (budget, request limit, private data, failure). */
  unreviewed: { reason: string; count: number }[];
}
