import type { AuditModule, RuleOptionEditor } from '@qa/core';
import * as contentAi from '../content/rules/ai-rules.js';
import * as contentBlog from '../content/rules/blog-rules.js';
import * as contentCollectionExpectations from '../content/rules/collection-expectation-rules.js';
import * as contentCollection from '../content/rules/collection-rules.js';
import * as contentInventory from '../content/rules/inventory-rules.js';
import * as contentMedia from '../content/rules/media-rules.js';
import * as contentProduct from '../content/rules/product-rules.js';
import * as contentProductSimilarity from '../content/rules/product-similarity-rules.js';
import * as contentProductUnits from '../content/rules/product-unit-rules.js';
import type { StoreAuditInput } from '../content/types.js';
import * as performanceRules from '../performance/rules.js';
import type { PerformanceAuditInput } from '../performance/types.js';
import type { CrawlAuditInput, Rule, RuleMeta } from '../types.js';
import * as uiAiRules from '../ui/ai-rules.js';
import * as uiDesignRules from '../ui/design-rules.js';
import * as uiRules from '../ui/rules.js';
import type { UiAuditInput } from '../ui/types.js';
import * as uxRules from '../ux/rules.js';
import type { UxAuditInput } from '../ux/types.js';
import { optionEditorsOf } from './option-editors.js';
import * as securityContent from './security/content-rules.js';
import * as securityCors from './security/cors-rules.js';
import * as securityLogin from './security/login-rules.js';
import * as securityThirdParty from './security/third-party-rules.js';
import * as securityTransport from './security/transport-rules.js';
import * as seoContent from './seo/content-rules.js';
import * as seoHreflang from './seo/hreflang-rules.js';
import * as seoPage from './seo/page-rules.js';
import * as seoShopify from './seo/shopify-rules.js';
import * as seoSite from './seo/site-rules.js';
import * as seoStructured from './seo/structured-data-rules.js';

const rulesIn = <Input>(module: Record<string, unknown>): Rule<Input>[] =>
  Object.values(module).filter(
    (value): value is Rule<Input> =>
      typeof value === 'object' && value !== null && 'evaluate' in value && 'id' in value,
  );

export const SEO_RULES: readonly Rule<CrawlAuditInput>[] = [
  ...rulesIn<CrawlAuditInput>(seoPage),
  ...rulesIn<CrawlAuditInput>(seoSite),
  ...rulesIn<CrawlAuditInput>(seoStructured),
  ...rulesIn<CrawlAuditInput>(seoShopify),
  ...rulesIn<CrawlAuditInput>(seoHreflang),
  ...rulesIn<CrawlAuditInput>(seoContent),
];
export const SECURITY_RULES: readonly Rule<CrawlAuditInput>[] = [
  ...rulesIn<CrawlAuditInput>(securityTransport),
  ...rulesIn<CrawlAuditInput>(securityContent),
  ...rulesIn<CrawlAuditInput>(securityThirdParty),
  ...rulesIn<CrawlAuditInput>(securityLogin),
  ...rulesIn<CrawlAuditInput>(securityCors),
];

/** Content & Store Data rule packs, one per sub-module job (MODULE_JOBS.CONTENT). */
export const CONTENT_RULES_BY_JOB = {
  'product-audit': [
    ...rulesIn<StoreAuditInput>(contentProduct),
    ...rulesIn<StoreAuditInput>(contentProductSimilarity),
    ...rulesIn<StoreAuditInput>(contentProductUnits),
  ],
  'inventory-audit': rulesIn<StoreAuditInput>(contentInventory),
  'collection-audit': [
    ...rulesIn<StoreAuditInput>(contentCollection),
    ...rulesIn<StoreAuditInput>(contentCollectionExpectations),
  ],
  'blog-audit': rulesIn<StoreAuditInput>(contentBlog),
  'media-audit': rulesIn<StoreAuditInput>(contentMedia),
  /** The AI content review (P12-03): runs only with an AI provider and the project's consent. */
  'ai-content': rulesIn<StoreAuditInput>(contentAi),
} as const satisfies Record<string, readonly Rule<StoreAuditInput>[]>;
export type ContentJobType = keyof typeof CONTENT_RULES_BY_JOB;

export const CONTENT_RULES: readonly Rule<StoreAuditInput>[] =
  Object.values(CONTENT_RULES_BY_JOB).flat();

/** Page performance: Core Web Vitals and Lighthouse opportunities (P7-04), an SEO sub-job. */
export const PERFORMANCE_RULES: readonly Rule<PerformanceAuditInput>[] =
  rulesIn<PerformanceAuditInput>(performanceRules);

/** Layout and image checks on rendered page × viewport captures (P5-04), and the design (P10-03). */
export const UI_RULES: readonly Rule<UiAuditInput>[] = [
  ...rulesIn<UiAuditInput>(uiRules),
  ...rulesIn<UiAuditInput>(uiDesignRules),
];
/** The AI UX review's topics (P12-03): run only in audits that asked for the review (D-071). */
export const UI_AI_RULES: readonly Rule<UiAuditInput>[] = rulesIn<UiAuditInput>(uiAiRules);

/** UX Basic: one rule per shopping-journey test (P5-06). */
export const UX_RULES: readonly Rule<UxAuditInput>[] = rulesIn<UxAuditInput>(uxRules);

type AnyRule =
  | Rule<CrawlAuditInput>
  | Rule<PerformanceAuditInput>
  | Rule<StoreAuditInput>
  | Rule<UiAuditInput>
  | Rule<UxAuditInput>;

/** Rule packs per module. */
export const RULES_BY_MODULE: Readonly<Partial<Record<AuditModule, readonly AnyRule[]>>> = {
  SEO: [...SEO_RULES, ...PERFORMANCE_RULES],
  SECURITY: SECURITY_RULES,
  CONTENT: CONTENT_RULES,
  UI: [...UI_RULES, ...UI_AI_RULES],
  UX: UX_RULES,
};

const ALL_RULES = Object.values(RULES_BY_MODULE).flatMap((rules) => rules ?? []);

/** A rule definition by id (for validating project settings). */
export function findRule(id: string): AnyRule | undefined {
  return ALL_RULES.find((rule) => rule.id === id);
}

/** Rules judged by AI: their findings are advice, left out of scores and check counts (P12-04). */
export const ADVISORY_RULE_IDS: readonly string[] = ALL_RULES.flatMap((rule) =>
  rule.advisory ? [rule.id] : [],
);
const advisoryIds = new Set(ADVISORY_RULE_IDS);
export const isAdvisoryRule = (id: string): boolean => advisoryIds.has(id);

export interface RuleCatalogEntry extends RuleMeta {
  defaultEnabled: boolean;
  advisory: boolean;
  /** Default values of the rule's tunables (null when it has none). */
  defaultOptions: unknown;
  /** How each tunable is edited (null when it has none). */
  optionEditors: Record<string, RuleOptionEditor> | null;
}

/** Static metadata of every rule (for the API/UI: check lists, settings). */
export function ruleCatalog(): RuleCatalogEntry[] {
  return ALL_RULES.map(({ evaluate: _evaluate, optionsSchema, ...meta }) => ({
    ...meta,
    defaultEnabled: meta.defaultEnabled ?? true,
    advisory: meta.advisory ?? false,
    defaultOptions: optionsSchema ? optionsSchema.parse({}) : null,
    optionEditors: optionsSchema ? optionEditorsOf(optionsSchema) : null,
  }));
}
