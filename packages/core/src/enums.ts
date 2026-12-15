/**
 * Domain vocabularies shared by API, workers and web.
 * String unions (not TS enums) so they stay erasable, serializable and usable in zod.
 * The Prisma enums in apps/server must list exactly the same values (guarded by a test).
 */

export const MEMBER_ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

const ROLE_RANK: Record<MemberRole, number> = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };

/** True when `actual` grants at least the permissions of `required`. */
export function hasRole(actual: MemberRole, required: MemberRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export const AUDIT_MODULES = ['UI', 'UX', 'SEO', 'CONTENT', 'SECURITY'] as const;
export type AuditModule = (typeof AUDIT_MODULES)[number];

/** The modules as people read them, the same in the app, reports and emails. */
export const MODULE_NAMES: Record<AuditModule, string> = {
  UI: 'UI',
  UX: 'UX',
  SEO: 'SEO',
  CONTENT: 'Content & store data',
  SECURITY: 'Security',
};

export const ISSUE_CATEGORIES = [
  'UI',
  'UX',
  'SEO',
  'CONTENT',
  'PRODUCT_DATA',
  'INVENTORY',
  'COLLECTION',
  'BLOG',
  'MEDIA',
  'SECURITY',
  /** Grammar, placeholders, contradictions and the like, from the AI content review (P12-03). */
  'CONTENT_QUALITY',
] as const;
export type IssueCategory = (typeof ISSUE_CATEGORIES)[number];

export const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const FINDING_TYPES = ['DEFECT', 'WARNING', 'RECOMMENDATION', 'INFO'] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

export const ISSUE_STATUSES = [
  'OPEN',
  'IN_PROGRESS',
  'FIXED',
  'VERIFIED',
  'IGNORED',
  'REOPENED',
] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

export const TEST_RUN_STATUSES = [
  'PENDING',
  'DISCOVERING',
  'SYNCING',
  'RUNNING',
  'ANALYZING',
  'GENERATING_REPORT',
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
] as const;
export type TestRunStatus = (typeof TEST_RUN_STATUSES)[number];

export const TERMINAL_RUN_STATUSES = [
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED',
] as const satisfies readonly TestRunStatus[];

export function isTerminalRunStatus(status: TestRunStatus): boolean {
  return (TERMINAL_RUN_STATUSES as readonly TestRunStatus[]).includes(status);
}

export const TEST_JOB_STATUSES = [
  'PENDING',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'SKIPPED',
  'CANCELLED',
] as const;
export type TestJobStatus = (typeof TEST_JOB_STATUSES)[number];

export const PLATFORMS = ['SHOPIFY', 'WOOCOMMERCE', 'MAGENTO', 'CUSTOM'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PROJECT_ENVIRONMENTS = ['PRODUCTION', 'STAGING', 'DEVELOPMENT'] as const;
export type ProjectEnvironment = (typeof PROJECT_ENVIRONMENTS)[number];

export const PROJECT_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Storefront page templates the crawler classifies pages into (PRD §2.1). */
export const PAGE_TYPES = [
  'HOME',
  'PRODUCT',
  'COLLECTION',
  'COLLECTION_LIST',
  'BLOG',
  'ARTICLE',
  'PAGE',
  'CART',
  'SEARCH',
  'ACCOUNT',
  'POLICY',
  'PASSWORD',
  'OTHER',
] as const;
export type PageType = (typeof PAGE_TYPES)[number];

/** How the crawler first found a page: the start URL, a link, or only the sitemap. */
export const DISCOVERY_SOURCES = ['SEED', 'LINK', 'SITEMAP', 'CANONICAL'] as const;
export type DiscoverySource = (typeof DISCOVERY_SOURCES)[number];

export const VERIFICATION_STATUSES = ['UNVERIFIED', 'VERIFIED'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const VERIFICATION_METHODS = ['DNS_TXT', 'SHOPIFY'] as const;
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];

/** What an issue is attached to: one page, a group of pages, the whole site, a link target, a cookie. */
/** What an issue is about: crawled pages/links/cookies, or synced store records (Phase 4). */
export const RULE_SCOPES = [
  'PAGE',
  'GROUP',
  'SITE',
  'LINK',
  'COOKIE',
  'PRODUCT',
  'VARIANT',
  'INVENTORY_LEVEL',
  'COLLECTION',
  'ARTICLE',
  'MEDIA',
] as const;
export type RuleScope = (typeof RULE_SCOPES)[number];

/**
 * Scopes of findings about a record of the store, known through its app: not always public (D-067),
 * and erased when the app goes (D-076).
 */
export const STORE_RECORD_SCOPES: ReadonlySet<RuleScope> = new Set([
  'PRODUCT',
  'VARIANT',
  'INVENTORY_LEVEL',
  'COLLECTION',
  'ARTICLE',
  'MEDIA',
]);

/** Per run and rule: did the check run, have nothing to check, or crash. */
export const RULE_EXECUTION_STATUSES = ['EXECUTED', 'NOT_APPLICABLE', 'ERRORED'] as const;
export type RuleExecutionStatus = (typeof RULE_EXECUTION_STATUSES)[number];

/** Why an issue changed status: a person, or the next audit confirming/refuting it. */
export const ISSUE_CHANGE_REASONS = ['DETECTED', 'USER', 'AUTO_RESOLVED', 'AUTO_REOPENED'] as const;
export type IssueChangeReason = (typeof ISSUE_CHANGE_REASONS)[number];

/** Issue statuses that still need work. */
export const ACTIVE_ISSUE_STATUSES = [
  'OPEN',
  'IN_PROGRESS',
  'REOPENED',
] as const satisfies readonly IssueStatus[];

// ---------- store integration (Phase 3) ----------

/** How a project's store is connected (DECISIONS D-027). */
export const STORE_CONNECTION_MODES = ['OAUTH', 'CLIENT_CREDENTIALS', 'ACCESS_TOKEN'] as const;
export type StoreConnectionMode = (typeof STORE_CONNECTION_MODES)[number];

/** NEEDS_REAUTH = the token can no longer be renewed (uninstalled, revoked or expired refresh token). */
export const STORE_CONNECTION_STATUSES = ['ACTIVE', 'NEEDS_REAUTH', 'DISCONNECTED'] as const;
export type StoreConnectionStatus = (typeof STORE_CONNECTION_STATUSES)[number];

export const SYNC_RUN_STATUSES = ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED'] as const;
export type SyncRunStatus = (typeof SYNC_RUN_STATUSES)[number];

/** A workspace's Figma connection (D-056): INVALID once Figma refuses its token. */
export const FIGMA_CONNECTION_STATUSES = ['ACTIVE', 'INVALID'] as const;
export type FigmaConnectionStatus = (typeof FIGMA_CONNECTION_STATUSES)[number];

/** A design file's last sync with Figma. */
export const FIGMA_FILE_STATUSES = ['PENDING', 'SYNCING', 'READY', 'FAILED'] as const;
export type FigmaFileStatus = (typeof FIGMA_FILE_STATUSES)[number];

export const SYNC_TRIGGERS = ['CONNECT', 'MANUAL', 'AUDIT', 'WEBHOOK'] as const;
export type SyncTrigger = (typeof SYNC_TRIGGERS)[number];

export const PRODUCT_STATUSES = ['ACTIVE', 'DRAFT', 'ARCHIVED', 'UNLISTED'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export const INVENTORY_POLICIES = ['DENY', 'CONTINUE'] as const;
export type InventoryPolicy = (typeof INVENTORY_POLICIES)[number];

export const COLLECTION_TYPES = ['MANUAL', 'SMART'] as const;
export type CollectionType = (typeof COLLECTION_TYPES)[number];

// ---------- reports, schedules, notifications (Phase 6) ----------

/** What a report covers: the executive summary or one module in detail. */
export const REPORT_SCOPES = ['EXECUTIVE', 'SEO', 'SECURITY', 'CONTENT', 'UI', 'UX'] as const;
export type ReportScope = (typeof REPORT_SCOPES)[number];

export const REPORT_STATUSES = ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const SCHEDULE_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type ScheduleFrequency = (typeof SCHEDULE_FREQUENCIES)[number];

/** Who started an audit: a person, or the project's schedule. */
export const RUN_TRIGGERS = ['MANUAL', 'SCHEDULE'] as const;
export type RunTrigger = (typeof RUN_TRIGGERS)[number];

export const UX_TEST_STATUSES = ['PASSED', 'FAILED', 'SKIPPED', 'ERRORED'] as const;
export type UxTestStatus = (typeof UX_TEST_STATUSES)[number];

export const EMAIL_STATUSES = ['SENT', 'FAILED'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];
