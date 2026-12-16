import { z } from 'zod';
import {
  fieldMetricsSchema,
  PERFORMANCE_SOURCES,
  PERFORMANCE_STRATEGIES,
  performancePageSchema,
} from './performance.js';
import { SECURITY_SCAN_LEVELS } from './security-scan.js';
import { CATALOG_KINDS } from './store-models.js';
import { THIRD_PARTY_CATEGORIES } from './third-parties.js';

/**
 * Result the discovery job stores in `test_jobs.result`; audit modules read it back, so it is a
 * validated contract rather than loose JSON.
 */
export const discoveryResultSchema = z.object({
  crawl: z.object({
    discovered: z.number(),
    crawled: z.number(),
    failed: z.number(),
    robotsBlocked: z.number(),
  }),
  /** Only a `COMPLETED` crawl proves that what it didn't see is gone (D-022). */
  stoppedBecause: z.enum(['COMPLETED', 'MAX_PAGES', 'TIME_LIMIT', 'UNANSWERED', 'CANCELLED']),
  policy: z.object({
    maxPages: z.number(),
    maxDepth: z.number(),
    concurrency: z.number(),
    minDelayMs: z.number(),
    /** Absent on audits before there was one. */
    timeLimitMs: z.number().optional(),
    respectRobots: z.boolean(),
  }),
  robots: z.object({
    url: z.string(),
    status: z.number().nullable(),
    found: z.boolean(),
    sitemaps: z.array(z.string()),
    crawlDelaySeconds: z.number().nullable(),
    importantPaths: z.array(z.object({ path: z.string(), allowed: z.boolean() })),
  }),
  sitemaps: z.array(
    z.object({
      url: z.string(),
      status: z.number().nullable(),
      kind: z.enum(['index', 'urlset', 'invalid', 'unreachable']),
      entryCount: z.number(),
    }),
  ),
  sitemapUrlCount: z.number(),
  linksChecked: z.number(),
  durationMs: z.number(),
});
export type DiscoveryResult = z.infer<typeof discoveryResultSchema>;

/** Dashboard facts the SEO job derives from the crawl (stored with its job result). */
export const seoFactsSchema = z.object({
  kind: z.literal('SEO'),
  crawledUrls: z.number(),
  htmlPages: z.number(),
  indexablePages: z.number(),
  sitemapUrls: z.number(),
  robotsFound: z.boolean(),
  crawlComplete: z.boolean(),
  /** Own-text size per template and duplicate clusters (P7-03); absent before it existed. */
  content: z
    .object({
      templates: z.array(
        z.object({
          pageType: z.string(),
          pages: z.number(),
          medianOwnWords: z.number(),
          thin: z.number(),
        }),
      ),
      duplicateClusters: z.number(),
      nearDuplicateClusters: z.number(),
    })
    .optional(),
  /** Structured data coverage on indexable pages (P7-01); absent on audits before it existed. */
  structuredData: z
    .object({
      pagesWithData: z.number(),
      invalidBlocks: z.number(),
      types: z.array(z.object({ type: z.string(), pages: z.number() })),
      productPages: z.number(),
      productPagesWithSchema: z.number(),
      /** Per template (page type): indexable pages, those with markup, and the types found. */
      templates: z
        .array(
          z.object({
            pageType: z.string(),
            pages: z.number(),
            withData: z.number(),
            types: z.array(z.string()),
          }),
        )
        .default([]),
      /** Product prices/availability were cross-checked with the store admin. */
      storeCrossCheck: z.boolean(),
    })
    .optional(),
});
export type SeoFacts = z.infer<typeof seoFactsSchema>;

/** Dashboard facts the Security job observed (header matrix, cookies, third parties). */
export const securityFactsSchema = z.object({
  kind: z.literal('SECURITY'),
  /** The level the checks ran at (D-057); audits before P11-01 ran passive only. */
  scanLevel: z.enum(SECURITY_SCAN_LEVELS).default('PASSIVE'),
  /** The site's own scripts read at the STANDARD level (P11-02); null below it. */
  scripts: z
    .object({ scanned: z.number(), sourceMaps: z.number(), skipped: z.number() })
    .nullable()
    .default(null),
  /** Sensitive-file probes (P11-03): STANDARD level on self-hosted sites; null otherwise. */
  files: z.object({ probed: z.number(), exposed: z.number() }).nullable().default(null),
  /**
   * Login pages read at the STANDARD level on self-hosted sites (P11-05, D-061); null when not
   * read (lower level, platform-hosted storefront, audits before P11-05).
   */
  login: z
    .object({
      /** Likely login addresses the crawled pages link to. */
      candidates: z.number(),
      /** Login forms the site serves itself, and whether other sites can frame them. */
      pages: z.array(z.object({ url: z.string(), framable: z.boolean() })),
      /** Hosts the site hands its login to (an identity provider, the platform). */
      offSite: z.array(z.string()),
    })
    .nullable()
    .default(null),
  /** CORS headers on the site's own responses (P11-05); null on audits before it. */
  cors: z
    .object({
      /** Responses that carried Access-Control-Allow-Origin. */
      responses: z.number(),
      origins: z.array(z.string()),
      credentials: z.boolean(),
    })
    .nullable()
    .default(null),
  /** Rate limiting seen in this audit's responses (P11-05); null on audits before it. */
  rateLimits: z
    .object({
      /** Responses that were 429 Too Many Requests. */
      refused: z.number(),
      announced: z.array(z.object({ name: z.string(), value: z.string(), url: z.string() })),
    })
    .nullable()
    .default(null),
  /** Response headers/cookies are set by the hosting platform (e.g. Shopify), not the merchant. */
  platformManaged: z.boolean(),
  checkedUrl: z.string().nullable(),
  https: z
    .object({
      reachable: z.boolean(),
      authorized: z.boolean(),
      protocol: z.string().nullable(),
      issuer: z.string().nullable(),
      validTo: z.string().nullable(),
      error: z.string().nullable(),
    })
    .nullable(),
  httpRedirect: z
    .object({
      status: z.number().nullable(),
      location: z.string().nullable(),
      error: z.string().nullable(),
    })
    .nullable(),
  /** OK, FAILING (merchant should act), PLATFORM (host-managed gap), NOT_APPLICABLE (e.g. HSTS on http). */
  headers: z.array(
    z.object({
      name: z.string(),
      value: z.string().nullable(),
      state: z.enum(['OK', 'FAILING', 'PLATFORM', 'NOT_APPLICABLE']),
    }),
  ),
  /** Names and flags only — cookie values are never stored. */
  cookies: z.array(
    z.object({
      name: z.string(),
      secure: z.boolean(),
      httpOnly: z.boolean(),
      sameSite: z.string().nullable(),
    }),
  ),
  thirdParties: z.array(
    z.object({
      host: z.string(),
      owner: z.enum(['PLATFORM', 'THIRD_PARTY']),
      types: z.array(z.string()),
      urls: z.number(),
      pages: z.number(),
      /** P11-04 (D-060); audits before it have none of these. */
      category: z.enum(THIRD_PARTY_CATEGORIES).default('UNKNOWN'),
      vendor: z.string().nullable().default(null),
      /** When an audit of the project first saw it (ISO); null before the inventory existed. */
      firstSeen: z.string().nullable().default(null),
      /** Seen for the first time in this audit, after a baseline. */
      isNew: z.boolean().default(false),
      suspicious: z.array(z.string()).default([]),
      /** Its scripts' size (bytes) where the servers said; null when unknown. */
      bytes: z.number().nullable().default(null),
    }),
  ),
});
export type SecurityFacts = z.infer<typeof securityFactsSchema>;

// ---------- Content & Store Data (Phase 4): one facts object per sub-module job ----------

const count = z.number().int().nonnegative();

/** PRD §6.3A catalogue overview + §6.5 tax summary. "Missing" counts cover live products. */
export const productFactsSchema = z.object({
  kind: z.literal('CONTENT_PRODUCTS'),
  totalProducts: count,
  byStatus: z.object({ ACTIVE: count, DRAFT: count, ARCHIVED: count, UNLISTED: count }),
  liveProducts: count,
  publishedOnlineStore: count,
  withMultipleVariants: count,
  totalVariants: count,
  missingImages: count,
  missingDescriptions: count,
  missingPrices: count,
  zeroPriceProducts: count,
  missingSkuProducts: count,
  duplicateSkuProducts: count,
  missingSeo: count,
  incomplete: count,
  tax: z.object({ taxableVariants: count, nonTaxableVariants: count, mixedProducts: count }),
});
export type ProductFacts = z.infer<typeof productFactsSchema>;

/** PRD §6.4 inventory metrics, per variant and per location (quantity names kept apart). */
export const inventoryFactsSchema = z.object({
  kind: z.literal('CONTENT_INVENTORY'),
  inventoryItems: count,
  trackedVariants: count,
  untrackedVariants: count,
  zeroAvailableVariants: count,
  negativeAvailableVariants: count,
  positiveStockVariants: count,
  productsWithDiscrepancies: count,
  byLocation: z.array(
    z.object({
      externalId: z.string(),
      name: z.string(),
      isActive: z.boolean(),
      fulfillsOnlineOrders: z.boolean(),
      levels: count,
      available: z.number().int(),
      onHand: z.number().int(),
      committed: z.number().int(),
      incoming: z.number().int(),
    }),
  ),
});
export type InventoryFacts = z.infer<typeof inventoryFactsSchema>;

/** PRD §6.6A collection overview. */
export const collectionFactsSchema = z.object({
  kind: z.literal('CONTENT_COLLECTIONS'),
  total: count,
  manual: count,
  automated: count,
  published: count,
  unpublished: count,
  empty: count,
  withUnavailableProducts: count,
  missingImage: count,
  missingDescription: count,
  missingSeo: count,
  productsInNoCollection: count,
  /** Automated collections whose membership was worked out from their conditions (P8-02)… */
  membershipChecked: count.default(0),
  /** …and those using conditions or sources the evaluator doesn't model. */
  membershipNotChecked: count.default(0),
});
export type CollectionFacts = z.infer<typeof collectionFactsSchema>;

/** PRD §6.7A blog overview. */
export const blogFactsSchema = z.object({
  kind: z.literal('CONTENT_BLOGS'),
  blogs: count,
  articles: count,
  published: count,
  drafts: count,
  scheduled: count,
  withoutImage: count,
  withoutExcerpt: count,
  missingSeo: count,
  withBrokenStoreLinks: count,
  withoutInternalLinks: count,
});
export type BlogFacts = z.infer<typeof blogFactsSchema>;

/** PRD §6.9A media inventory (file sizes only for the probed sample). */
export const mediaFactsSchema = z.object({
  kind: z.literal('CONTENT_MEDIA'),
  totalImages: count,
  productImages: count,
  collectionImages: count,
  articleImages: count,
  withoutAlt: count,
  oversizedDimensions: count,
  undersized: count,
  inconsistentAspectProducts: count,
  failed: count,
  probedFiles: count,
  oversizedFiles: count,
  /** Downloaded and measured images (P8-04, a sample), blurry ones, duplicate-picture groups. */
  analysedImages: count.default(0),
  blurryImages: count.default(0),
  duplicatePictures: count.default(0),
});
export type MediaFacts = z.infer<typeof mediaFactsSchema>;

/** The AI content review of an audit (P12-03): what it read and why the rest wasn't. */
export const contentAiFactsSchema = z.object({
  kind: z.literal('CONTENT_AI'),
  reviewed: count,
  /** Texts unchanged since an earlier review: answered from the cache, at no cost. */
  fromCache: count,
  withIssues: count,
  issues: count,
  /** Texts not reviewed this audit, by reason (budget, request limit, private data, failure). */
  unreviewed: z.array(z.object({ reason: z.string(), count })),
  models: z.array(z.string()),
});
export type ContentAiFacts = z.infer<typeof contentAiFactsSchema>;

/** UI Basic run facts (P5): what was rendered, at which viewports. */
export const uiFactsSchema = z.object({
  kind: z.literal('UI'),
  pages: count,
  viewports: z.array(z.string()),
  captures: count,
  failedCaptures: count,
  durationMs: count,
  /** The AI UX review (P12-03): screens read, and those left out by reason; null when not asked. */
  aiUxReview: z
    .object({
      screens: count,
      withRemarks: count,
      unreviewed: z.array(z.object({ reason: z.string(), count })),
    })
    .nullable()
    .default(null),
  /** Screens next to their reference design (P10-03); null when the audit had none to compare. */
  design: z.object({ compared: count, differing: count }).nullable().default(null),
});
export type UiFacts = z.infer<typeof uiFactsSchema>;

/** UX Basic run facts (P5-06). */
export const uxFactsSchema = z.object({
  kind: z.literal('UX'),
  tests: count,
  passed: count,
  failed: count,
  skipped: count,
  errored: count,
  durationMs: count,
});
export type UxFacts = z.infer<typeof uxFactsSchema>;

/** Dashboard facts of the performance job (P7-04): sampled pages, lab and real-user metrics. */
export const performanceFactsSchema = z.object({
  kind: z.literal('PERFORMANCE'),
  strategy: z.enum(PERFORMANCE_STRATEGIES),
  /** Facts stored before the local fallback existed all came from PageSpeed Insights. */
  source: z.enum(PERFORMANCE_SOURCES).default('PAGESPEED'),
  pages: z.array(performancePageSchema),
  /** Real-user metrics of the whole origin (CrUX), when Chrome has enough data. */
  origin: fieldMetricsSchema.nullable(),
  /** False when no API key was configured, so CrUX was not queried. */
  fieldDataQueried: z.boolean(),
});
export type PerformanceFacts = z.infer<typeof performanceFactsSchema>;

/** Storefront ↔ store admin reconciliation (P8-01), per record kind and per menu. */
export const storefrontFactsSchema = z.object({
  kind: z.literal('STOREFRONT'),
  /** False when the crawl stopped early: records may simply not have been reached. */
  crawlComplete: z.boolean(),
  records: z.array(
    z.object({
      kind: z.enum(CATALOG_KINDS),
      /** Live on the online store according to the admin, and hidden there. */
      live: z.number().int(),
      hidden: z.number().int(),
      /** Live records whose storefront URL this crawl requested, and those that failed. */
      liveCrawled: z.number().int(),
      liveFailing: z.number().int(),
      /** Hidden records the storefront still served, and hidden records pages link to. */
      hiddenOpened: z.number().int(),
      hiddenLinked: z.number().int(),
      /** Live records no crawled page links to (complete crawls only, P8-03). */
      orphans: z.number().int().default(0),
    }),
  ),
  /** The internal link graph (P8-03); absent on audits from before it existed. */
  linking: z
    .object({
      /** Live products and collections by clicks from the home page: 1, 2, 3, 4, 5 or more. */
      clickDepth: z.array(
        z.object({
          kind: z.enum(['PRODUCT', 'COLLECTION']),
          counts: z.array(z.number().int()),
          /** Crawled, linked from somewhere, but no click path from the home page. */
          unreachable: z.number().int(),
        }),
      ),
      /** Pages linking to the most other store pages. */
      hubs: z.array(
        z.object({ url: z.string(), outbound: z.number().int(), inbound: z.number().int() }),
      ),
      /** Live collections with live products that no menu links to; null without menus. */
      notInNavigation: z.number().int().nullable(),
    })
    .optional(),
  /** Empty when the store's navigation couldn't be read. */
  menus: z.array(
    z.object({
      handle: z.string(),
      title: z.string(),
      items: z.number().int(),
      problems: z.number().int(),
    }),
  ),
});
export type StorefrontFacts = z.infer<typeof storefrontFactsSchema>;

export const moduleFactsSchema = z.discriminatedUnion('kind', [
  performanceFactsSchema,
  storefrontFactsSchema,
  uiFactsSchema,
  uxFactsSchema,
  seoFactsSchema,
  securityFactsSchema,
  productFactsSchema,
  inventoryFactsSchema,
  collectionFactsSchema,
  blogFactsSchema,
  mediaFactsSchema,
  contentAiFactsSchema,
]);
export type ModuleFacts = z.infer<typeof moduleFactsSchema>;

/** What `run.finalize` stores in `test_runs.summary`. */
export const runSummarySchema = z.object({
  jobs: z.record(z.string(), z.number()),
  scores: z
    .object({
      overall: z.number().nullable(),
      modules: z.record(z.string(), z.number().nullable()),
    })
    .optional(),
  /** When the store data this audit used was synced (P3-08). */
  storeSnapshotAt: z.string().optional(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

/** Overall score stored with a finished run (null when nothing was scored). */
export function overallScoreOf(summary: unknown): number | null {
  const parsed = runSummarySchema.safeParse(summary);
  return parsed.success ? (parsed.data.scores?.overall ?? null) : null;
}
