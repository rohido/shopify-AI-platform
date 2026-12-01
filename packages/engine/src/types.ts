import type {
  AuditModule,
  EvidenceItem,
  FindingType,
  InventoryPolicy,
  IssueCategory,
  PageSnapshotMetadata,
  PageType,
  RuleScope,
  Severity,
} from '@qa/core';
import type { z } from 'zod';

/** Static description of a check; copied onto every issue it raises. */
export interface RuleMeta {
  /** `module.area.check`, e.g. `seo.title.missing`. Stable forever (part of fingerprints). */
  id: string;
  module: AuditModule;
  category: IssueCategory;
  severity: Severity;
  findingType: FindingType;
  scope: RuleScope;
  title: string;
  /** Why it matters, in plain language. */
  description: string;
  /** What to do about it. */
  recommendation: string;
  /** Relative importance inside the module score (default 1). */
  weight?: number;
  /** How sure the check is (0–1, default 1); lowers the score weight of heuristic checks. */
  confidence?: number;
  /** False for checks that only apply to some stores ("where applicable"): projects opt in. */
  defaultEnabled?: boolean;
}

/** One problem found by a rule. Fields left undefined fall back to the rule's metadata. */
export interface Finding {
  entityKey: string;
  pageUrl?: string | null;
  title?: string;
  detail?: string;
  severity?: Severity;
  findingType?: FindingType;
  confidence?: number;
  discriminator?: string;
  evidence: EvidenceItem[];
}

export interface RuleOutcome {
  /** Entities the rule could judge (pages, links, …). 0 means "not applicable". */
  applicable: number;
  /** Entities that failed; defaults to the number of non-informational findings. */
  failed?: number;
  findings: Finding[];
  /**
   * Entity keys the rule actually evaluated this run. An open issue whose entity was evaluated
   * and not flagged again is verifiably fixed; one that wasn't evaluated stays open.
   */
  checked?: string[];
}

/** A rule as the runner sees it: metadata, optional tunables and a pure evaluator. */
export interface Rule<Input> extends RuleMeta {
  /** Schema of per-project tunables (every field defaulted, so `{}` parses), or null. */
  optionsSchema: z.ZodType | null;
  /** Pure: same input + options → same outcome, no I/O. Invalid options fall back to defaults. */
  evaluate(input: Input, options?: unknown): RuleOutcome;
}

export type RuleSpec<Input, Options> = RuleMeta & {
  /** Tunables schema; every field must have a default. Omit for rules without tunables. */
  options?: z.ZodType<Options> | undefined;
  evaluate(input: Input, options: Options): RuleOutcome;
};

export function defineRule<Input, Options = undefined>(
  spec: RuleSpec<Input, Options>,
): Rule<Input> {
  const { evaluate, options: schema, ...meta } = spec;
  if (!schema) {
    // Options is `undefined` for rules declared without a schema.
    return {
      ...meta,
      optionsSchema: null,
      evaluate: (input) => evaluate(input, undefined as Options),
    };
  }
  const defaults = schema.parse({});
  return {
    ...meta,
    optionsSchema: schema,
    evaluate(input, raw) {
      const parsed = raw === undefined ? null : schema.safeParse(raw);
      return evaluate(input, parsed?.success ? parsed.data : defaults);
    },
  };
}

// ---------- crawl-based input (SEO + Security basic) ----------

export interface AuditLink {
  href: string;
  internal: boolean;
  nofollow: boolean;
  status: number | null;
  checkError: string | null;
  text: string | null;
}

export interface AuditImage {
  src: string;
  alt: string | null;
  width: string | null;
  height: string | null;
}

export interface AuditResource {
  url: string;
  type: 'SCRIPT' | 'STYLESHEET' | 'IFRAME' | 'IMAGE';
  thirdParty: boolean;
}

export interface AuditPage {
  /** URL as requested (from a link, the sitemap or the seed). */
  url: string;
  /** URL the content was served from after redirects. */
  finalUrl: string | null;
  pageType: PageType;
  status: number | null;
  depth: number;
  inSitemap: boolean;
  contentType: string | null;
  /** `CODE: message` when the fetch failed or was skipped (e.g. `ROBOTS_DISALLOWED: …`). */
  error: string | null;
  /** An internal HTML body was parsed, so the content fields in `meta` are meaningful. */
  parsed: boolean;
  meta: PageSnapshotMetadata | null;
  links: AuditLink[];
  images: AuditImage[];
  resources: AuditResource[];
}

export interface TlsFacts {
  reachable: boolean;
  authorized: boolean;
  authorizationError: string | null;
  protocol: string | null;
  validTo: string | null;
  issuer: string | null;
}

export interface SecretMatch {
  type: string;
  label: string;
  severity: Severity;
  findingType: FindingType;
  /** Never the secret itself: a short prefix/suffix and a hash for de-duplication. */
  redacted: string;
  hash: string;
  pageUrl: string;
}

/** One request to the platform's store domain (e.g. `store.myshopify.com`), redirects not followed. */
export interface PlatformDomainFacts {
  domain: string;
  /** The URL that was requested. */
  url: string;
  status: number | null;
  location: string | null;
  error: string | null;
}

/** Admin catalogue facts for cross-checking product structured data (P7-01). */
export interface StoreOfferIndex {
  /** Shop currency (ISO 4217): Admin prices are in this currency. */
  currency: string;
  products: StoreOfferProduct[];
}

export interface StoreOfferProduct {
  externalId: string;
  handle: string;
  title: string;
  adminUrl: string | null;
  variants: StoreOfferVariant[];
}

export interface StoreOfferVariant {
  externalId: string;
  /** The id storefront URLs use for this variant (`?variant=`), from the platform adapter. */
  storefrontId: string | null;
  title: string;
  sku: string | null;
  /** Decimal string in the shop currency. */
  price: string;
  inventoryTracked: boolean;
  inventoryPolicy: InventoryPolicy;
  inventoryQuantity: number | null;
}

export interface CrawlAuditInput {
  origin: string;
  siteHosts: string[];
  /** Set when the storefront is hosted by a platform that controls response headers/cookies. */
  platformHosted: 'SHOPIFY' | null;
  /** False when the crawl stopped early (page cap, cancel): site-wide "absence" checks are unsafe. */
  crawlComplete: boolean;
  robots: {
    status: number | null;
    found: boolean;
    sitemaps: string[];
    importantPaths: { path: string; allowed: boolean }[];
  } | null;
  sitemaps: { url: string; status: number | null; kind: string; entryCount: number }[];
  pages: AuditPage[];
  /** Security probes; null when the run didn't include them (e.g. SEO-only input). */
  transport: {
    https: TlsFacts | null;
    httpRedirect: { status: number | null; location: string | null; error: string | null } | null;
  } | null;
  secrets: SecretMatch[];
  /** The store's catalogue from this audit's sync; null/absent without a connected store. */
  store?: StoreOfferIndex | null;
  /** How the platform's own store domain answers (P7-02); null/absent when not probed. */
  platformDomain?: PlatformDomainFacts | null;
  /** Evaluation time (ISO); injected so rules stay deterministic. */
  now: string;
}
