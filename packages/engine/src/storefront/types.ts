import type { CatalogKind, StoreMenu } from '@qa/core';

/**
 * Storefront ↔ store admin reconciliation (P8-01): what shoppers get on the storefront (this
 * audit's crawl) against what the store admin says should be there (this audit's sync).
 */

/** A synced record that has a page of its own on the storefront. */
export interface CatalogRecord {
  kind: CatalogKind;
  externalId: string;
  /** The id storefront pages print for it (`resourceId`), from the platform adapter. */
  storefrontId: string | null;
  title: string;
  handle: string;
  /** Articles: their blog's handle (article URLs are `/blogs/<blog>/<article>`). */
  blogHandle: string | null;
  /** Why shoppers can't open it on the online store ("Draft", "Archived", …); null when live. */
  hiddenBecause: string | null;
  /** False for live records nobody is meant to browse to (unlisted products, the home page's collection). */
  listed: boolean;
  adminUrl: string | null;
  /** Collections: member products live on the online store, and how many of them can be bought. */
  liveProducts: number | null;
  purchasableProducts: number | null;
}

/** One crawled URL, as far as reconciliation needs it. */
export interface StorefrontPage {
  /** The requested URL (absolute, normalized by the crawler). */
  url: string;
  /** Where the request ended after redirects, when it moved. */
  finalUrl: string | null;
  /** Null when the fetch itself failed (timeout, connection error). */
  status: number | null;
  /** The record the served page says it renders (its kind and storefront id). */
  resource: { kind: CatalogKind; storefrontId: string } | null;
  /** Internal links on the page. */
  links: { url: string; text: string | null }[];
}

export interface StorefrontAuditInput {
  origin: string;
  /** Hosts serving the storefront, to tell store links (and menu URLs) from other sites. */
  siteHosts: string[];
  /** False when the crawl stopped early: "no page links here any more" can't be concluded. */
  crawlComplete: boolean;
  /** Where the records come from, shown on evidence (e.g. "Shopify Admin API"). */
  source: string;
  records: CatalogRecord[];
  pages: StorefrontPage[];
  /** Online-store navigation; empty when the store's menus couldn't be read. */
  menus: StoreMenu[];
}
