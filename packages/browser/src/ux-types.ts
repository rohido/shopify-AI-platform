import type { StoreHeaders } from '@qa/crawler';
import type { AccessibilityReport } from './accessibility.js';
import type { AssetCache } from './asset-cache.js';
import type { HostGate, WaitOptions } from './host-gate.js';
import type { ViewportSpec } from './session.js';
import type { VariantMatrix, VariantProductPlan } from './variants.js';

/** PRD §4.7 result of one UX test: the business outcome, not "the click didn't throw". */
export interface UxTestResult {
  testId: UxTestId;
  name: string;
  viewport: string;
  status: 'PASSED' | 'FAILED' | 'SKIPPED' | 'ERRORED';
  preconditions: string;
  pageUrl: string | null;
  target: string | null;
  action: string;
  expected: string;
  actual: string;
  failureReason: string | null;
  durationMs: number;
  /** Viewport screenshot (PNG) at the end of the test. */
  screenshot: Buffer | null;
  /** Up to 20 supporting lines (broken links, console messages, failed requests). */
  details: string[];
  /** The variant matrix behind the `variant.*` tests (P9-01), on `variant.matrix` only. */
  matrix?: VariantMatrix | null;
  /** What axe-core found (P9-06), on `a11y.violations` only. */
  accessibility?: AccessibilityReport | null;
  /** ERRORED because the store refused the audit (bot check, rate limit), not for another reason. */
  blocked?: boolean;
  /** SKIPPED because the site has nothing of the kind: nothing about it can be broken. */
  absent?: boolean;
  /**
   * The journey's video (WebM), kept only when the test failed (P9-07). The tests of one session
   * share the same buffer.
   */
  video?: Buffer | null;
}

export type UxTestId =
  | 'page.console_errors'
  | 'page.failed_requests'
  | 'a11y.violations'
  | 'nav.links_resolve'
  | 'nav.mobile_menu'
  | 'nav.mobile_reach'
  | 'nav.mega_menu'
  | 'nav.sticky_header'
  | 'nav.breadcrumbs'
  | 'search.results'
  | 'form.newsletter_required'
  | 'form.newsletter_email'
  | 'form.contact_required'
  | 'form.contact_email'
  | 'collection.filter'
  | 'collection.sort'
  | 'collection.pagination'
  | 'cart.add_to_cart'
  | 'cart.page_line'
  | 'cart.persistence'
  | 'cart.subtotal'
  | 'cart.quantity'
  | 'cart.free_shipping'
  | 'cart.discount_invalid'
  | 'cart.remove'
  | 'cart.drawer'
  | 'cart.empty_state'
  | 'checkout.reachable'
  | 'variant.matrix'
  | 'variant.price'
  | 'variant.availability'
  | 'variant.url'
  | 'variant.image';

export interface UxPlan {
  origin: string;
  /** Sampled templates; the first product page is used for cart tests. */
  pages: { url: string; pageType: string }[];
  /** A word of a real product's title; null when no product is known. */
  searchTerm: string | null;
  /** False for a site without a shop: journeys through products and the cart have nowhere to go. */
  shop: boolean;
  /** Why nobody can check out at the moment, e.g. the store is paused: no fault of the theme. */
  checkoutOff?: string;
  desktop: ViewportSpec;
  mobile: ViewportSpec;
  /** Products whose variants are picked one by one (P9-01), with admin truth when connected. */
  variantProducts?: VariantProductPlan[];
  /** The store's main menu from the admin (P9-04), when the store is synced in this audit. */
  menu?: MenuItemPlan[] | null;
}

/** One item of the store's main menu, flattened with its depth. */
export interface MenuItemPlan {
  title: string;
  /** As the platform stores it: a path, or an absolute URL. */
  url: string;
  depth: number;
  /** Has no children: shoppers must be able to reach it (parents are often just toggles). */
  leaf: boolean;
}

export interface UxRunOptions {
  /** The sessions' egress proxy (see `SessionOptions.proxyUrl`). */
  proxyUrl: string;
  isAllowedHost: (host: string) => boolean;
  userAgent: string;
  cookies?: { name: string; value: string; url: string }[];
  /** Shared per-host politeness (see `HostGate`). */
  gate?: HostGate;
  /** Shared static-file cache (see `AssetCache`). */
  assetCache?: AssetCache;
  /** The store's own headers for its requests (see `SessionOptions.storeHeaders`). */
  storeHeaders?: StoreHeaders;
  /** Where journey sessions record their video; only failed journeys keep it (P9-07). */
  videoDir?: string;
  /** Told when the audit waits for the store to let it back in, and able to end the wait (P9-08). */
  wait?: WaitOptions;
}
