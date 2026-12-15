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
import type { FileScan } from './exposed-files.js';
import type { LoginScan } from './login-pages.js';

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
  /**
   * Judged by AI: advice shown next to the audit's result, never part of it (P12-04, D-072).
   * Whatever the model answers or a project sets, `defineRule` and the runner give it no score
   * weight, don't count it as a failing check and keep it from being a DEFECT or CRITICAL.
   */
  advisory?: boolean;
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
  /**
   * This run didn't see all the rule judges (its input wasn't gathered at this scan level, or
   * only in part): a complete crawl then doesn't stand for the rest, only `checked` counts.
   */
  partial?: boolean;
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
  const { evaluate, options: schema, ...given } = spec;
  if (given.advisory && (given.findingType === 'DEFECT' || given.severity === 'CRITICAL')) {
    throw new Error(`${given.id} is advice: it can't be a DEFECT or CRITICAL`);
  }
  const meta = given.advisory ? { ...given, weight: 0 } : given;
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

/** Where a credential-shaped string was found (P11-02). */
export interface SecretLocation {
  /** PAGE: a page's HTML, inline scripts included; SCRIPT: one of the site's own script files;
   * SOURCE_MAP: an original source file a script's public source map carries; FILE: a sensitive
   * file the site publishes (P11-03). */
  via: 'PAGE' | 'SCRIPT' | 'SOURCE_MAP' | 'FILE';
  /** The page, script or source map. */
  url: string;
  /** For a source map: the original file (its `sources` entry). */
  file: string | null;
}

export interface SecretMatch {
  type: string;
  label: string;
  severity: Severity;
  findingType: FindingType;
  /** How likely this is a working credential, from its format and surroundings (0–1). */
  confidence: number;
  /** What the confidence rests on, in words: "checksum matches", "secret key next to it". */
  basis: string;
  /** Never the secret itself: its known prefix (or the name it is assigned to) and an ellipsis. */
  redacted: string;
  /** Hash of the value, to recognize it again without keeping it. */
  hash: string;
  location: SecretLocation;
}

/** One of the site's own scripts, read at the STANDARD scan level (P11-02). */
export interface ScannedScript {
  url: string;
  bytes: number;
  /** Its public source map; `url` is null for one inlined in the script. */
  sourceMap: { url: string | null; files: number; withContent: number } | null;
}

/** What the STANDARD scan level read of the site's own scripts. */
export interface ScriptScan {
  scanned: ScannedScript[];
  /** Scripts that couldn't be read (status, size, not a script) or were over the limit. */
  skipped: { url: string; reason: string }[];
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
  /** The site's own scripts as read at the STANDARD scan level; null/absent below it (D-057). */
  scripts?: ScriptScan | null;
  /** Sensitive-file probes at the STANDARD level on self-hosted sites; null/absent otherwise. */
  files?: FileScan | null;
  /** Login pages read at the STANDARD level on self-hosted sites (P11-05); null/absent otherwise. */
  login?: LoginScan | null;
  /** Third-party context the security job adds (P11-04, D-060); null/absent elsewhere. */
  thirdParty?: {
    /** When earlier audits first saw each domain (ISO); null on the first audit, the baseline. */
    known: Readonly<Record<string, string>> | null;
    /** The configured blocklist of malicious domains; null when none is configured. */
    blocklist: ReadonlySet<string> | null;
    /** A blocklist is configured but couldn't be loaded this time. */
    blocklistMissing: boolean;
    /** Third-party script sizes in bytes, where the servers said (`Content-Length`). */
    scriptBytes: Readonly<Record<string, number>>;
  } | null;
  /** The store's catalogue from this audit's sync; null/absent without a connected store. */
  store?: StoreOfferIndex | null;
  /** How the platform's own store domain answers (P7-02); null/absent when not probed. */
  platformDomain?: PlatformDomainFacts | null;
  /** Evaluation time (ISO); injected so rules stay deterministic. */
  now: string;
}
