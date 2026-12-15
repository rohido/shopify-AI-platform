import type {
  AiRunSummary,
  AiTask,
  LinkSuggestionStatus,
  VisualRegion,
  VisualReview,
} from './ai.js';
import type { DesignComparison } from './design-comparison.js';
import type {
  DesignReferenceDto,
  DesignSuggestionDto,
  NamedViewport,
} from './design-references.js';
import type {
  AuditModule,
  CollectionType,
  DiscoverySource,
  FigmaConnectionStatus,
  FigmaFileStatus,
  FindingType,
  IssueCategory,
  IssueChangeReason,
  IssueStatus,
  MemberRole,
  PageType,
  Platform,
  ProductStatus,
  ProjectEnvironment,
  ProjectStatus,
  ReportScope,
  ReportStatus,
  RuleExecutionStatus,
  RuleScope,
  RunTrigger,
  ScheduleFrequency,
  Severity,
  StoreConnectionMode,
  StoreConnectionStatus,
  SyncRunStatus,
  SyncTrigger,
  TestJobStatus,
  TestRunStatus,
  VerificationMethod,
  VerificationStatus,
} from './enums.js';
import type { EvidenceItem } from './evidence.js';
import type { ModuleFacts } from './job-results.js';
import type { Plan } from './plans.js';
import type { AuditConfiguration, RuleOverride } from './schemas.js';
import type { CatalogKind, ShopInfo, StoreDataCounts } from './store-models.js';
import type { ContentBlock, StructuredData } from './structured-data.js';
import type { VariantMatrixDto } from './variant-matrix.js';

/**
 * Response contracts of the HTTP API. The server types its return values with these and the web
 * app consumes them, so a contract change fails the build on both sides. Dates are ISO strings.
 */

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface UserDto {
  id: string;
  name: string;
  email: string;
}

export interface OrganizationDto {
  id: string;
  name: string;
  slug: string;
  role: MemberRole;
}

export interface MeResponse {
  user: UserDto;
  /** Empty when the user deleted or left the last one. */
  organizations: OrganizationDto[];
  /** Whether they run the platform itself (queues, failed jobs), whatever workspaces they are in. */
  operator: boolean;
  retention: RetentionDto;
}

/** How long the platform keeps things (D-076), for the texts that promise it. */
export interface RetentionDto {
  /** Days a deleted project or workspace can come back, and a disconnected store's findings stay. */
  graceDays: number;
  /** Days an audit keeps its screenshots, recordings, reports and page details. */
  evidenceDays: number;
}

export interface MemberDto {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: MemberRole;
  createdAt: string;
}

export interface RunSummaryDto {
  id: string;
  status: TestRunStatus;
  createdAt: string;
  completedAt: string | null;
  /** Overall health score of a finished run; null while running or when nothing was scored. */
  overallScore: number | null;
}

export interface ProjectDto {
  id: string;
  organizationId: string;
  name: string;
  websiteUrl: string;
  normalizedDomain: string;
  platform: Platform;
  environment: ProjectEnvironment;
  status: ProjectStatus;
  configuration: AuditConfiguration;
  createdAt: string;
  updatedAt: string;
  lastRun: RunSummaryDto | null;
  /** The password itself is never returned. */
  hasStorefrontPassword: boolean;
  /**
   * The merchant authorized the audit's requests (crawler access signature, P9-09), and until
   * when; null when they didn't. The signature itself is never returned.
   */
  crawlerAccess: { expiresAt: string | null } | null;
  verificationStatus: VerificationStatus;
  /** Store connection summary (no credentials); null when the store isn't connected. */
  store: { shopDomain: string; mode: StoreConnectionMode; status: StoreConnectionStatus } | null;
}

export interface ProjectVerificationDto {
  status: VerificationStatus;
  method: VerificationMethod | null;
  verifiedAt: string | null;
  /** DNS TXT record to create (either name works). */
  recordNames: string[];
  recordValue: string;
}

export interface CrawlProgress {
  discovered: number;
  crawled: number;
  failed: number;
  robotsBlocked: number;
}

export interface PageSummaryDto {
  id: string;
  url: string;
  finalUrl: string | null;
  pageType: PageType;
  httpStatus: number | null;
  depth: number;
  discoveredVia: DiscoverySource;
  inSitemap: boolean;
  isIndexable: boolean;
  title: string | null;
  responseTimeMs: number | null;
  error: string | null;
  lastCrawledAt: string | null;
}

export interface PageLinkDto {
  destinationUrl: string;
  anchorText: string | null;
  isInternal: boolean;
  nofollow: boolean;
  httpStatus: number | null;
  checkError: string | null;
}

export interface PageAssetDto {
  assetType: 'IMAGE' | 'SCRIPT' | 'STYLESHEET' | 'IFRAME';
  assetUrl: string;
  altText: string | null;
  width: string | null;
  height: string | null;
}

/** Evidence captured for a page in one run (stored as JSON on the snapshot). */
export interface PageSnapshotMetadata {
  /** HTTP status of the final response (P7-05); absent on snapshots captured before it existed. */
  status?: number | null;
  redirects: { url: string; status: number; location: string }[];
  redirectError: 'LOOP' | 'TOO_MANY' | null;
  timing: { ttfbMs: number; totalMs: number } | null;
  headers: Record<string, string>;
  cookies: string[];
  title: string | null;
  titleCount: number;
  metaDescription: string | null;
  metaDescriptionCount: number;
  metaRobots: string | null;
  canonicals: string[];
  hreflang: { lang: string; href: string }[];
  htmlLang: string | null;
  viewport: string | null;
  headings: { level: number; text: string }[];
  wordCount: number;
  openGraph: Record<string, string>;
  jsonLd: { type: string | null; valid: boolean; error: string | null }[];
  /** Normalized schema.org data (P7-01); absent on snapshots captured before it existed. */
  structuredData?: StructuredData | null;
  /** Main-text block fingerprints (P7-03); absent on snapshots captured before it existed. */
  contentBlocks?: ContentBlock[] | null;
  classificationSource: string;
  shopify: { detected: boolean; pageType: string | null; themeName: string | null } | null;
  bodyTruncated: boolean;
}

export interface PageDetailDto extends PageSummaryDto {
  canonicalUrl: string | null;
  contentType: string | null;
  contentLength: number | null;
  shopifyResource: { type: string | null; id: string | null } | null;
  snapshot: { testRunId: string; capturedAt: string; metadata: PageSnapshotMetadata } | null;
  outboundLinks: PageLinkDto[];
  inboundLinkCount: number;
  assets: PageAssetDto[];
}

/** A deleted project until it is erased (D-076). */
export interface DeletedProjectDto {
  id: string;
  name: string;
  websiteUrl: string;
  deletedAt: string;
  /** From then on it can't come back. */
  erasedAfter: string;
}

export interface ProjectOverviewDto {
  project: ProjectDto;
  runs: {
    total: number;
    active: number;
    lastCompletedAt: string | null;
  };
  recentRuns: RunSummaryDto[];
  /** Health scores from the latest finished audit; null until a scored module has run. */
  scores: ScoresDto;
}

export interface TestJobDto {
  id: string;
  jobType: string;
  queueName: string;
  module: AuditModule | null;
  status: TestJobStatus;
  attempts: number;
  startedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  result: Record<string, unknown> | null;
}

export interface TestRunDto {
  id: string;
  organizationId: string;
  projectId: string;
  projectName: string;
  status: TestRunStatus;
  modules: AuditModule[];
  configuration: AuditConfiguration;
  trigger: RunTrigger;
  triggeredBy: UserDto | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  overallScore: number | null;
}

export interface TestRunDetailDto extends TestRunDto {
  jobs: TestJobDto[];
  /** When its screenshots, recordings, reports and page details were removed for age. */
  evidenceRemovedAt: string | null;
  /** The AI summary (P12-03); null when the audit had no AI. */
  aiSummary: AiRunSummary | null;
}

export interface JobCounts {
  total: number;
  pending: number;
  running: number;
  completed: number;
  failed: number;
  skipped: number;
  cancelled: number;
}

/** Payload of each Server-Sent Event on GET /test-runs/:id/progress. */
export interface RunProgressEvent {
  testRunId: string;
  status: TestRunStatus;
  jobs: JobCounts;
  /** 0–100, derived from finished jobs. */
  percent: number;
  /** Live crawl counters while discovery runs (null before it starts). */
  crawl: CrawlProgress | null;
  at: string;
}

export interface CreatedResponse {
  id: string;
}

export interface ScoresDto {
  overall: number | null;
  modules: Partial<Record<AuditModule, number | null>>;
  testRunId: string | null;
}

export type SeverityCounts = Record<Severity, number>;

export interface IssueDto {
  id: string;
  projectId: string;
  projectName: string;
  ruleId: string;
  module: AuditModule;
  category: IssueCategory;
  severity: Severity;
  findingType: FindingType;
  /** Suggested by an AI review: advice, left out of scores and check counts (P12-04). */
  advisory: boolean;
  title: string;
  /** Latest finding-specific detail (e.g. "72 characters (long)"). */
  detail: string | null;
  description: string;
  recommendation: string;
  entityType: RuleScope;
  entityKey: string;
  pageUrl: string | null;
  status: IssueStatus;
  confidence: number;
  occurrenceCount: number;
  firstSeenRunId: string;
  lastSeenRunId: string;
  firstDetectedAt: string;
  lastDetectedAt: string;
  resolvedAt: string | null;
  assignee: UserDto | null;
}

export interface IssueOccurrenceDto {
  testRunId: string;
  severity: Severity;
  detail: string | null;
  detectedAt: string;
  evidence: EvidenceItem[];
}

export interface IssueCommentDto {
  id: string;
  author: UserDto;
  body: string;
  createdAt: string;
}

export interface IssueHistoryDto {
  id: string;
  fromStatus: IssueStatus | null;
  toStatus: IssueStatus;
  reason: IssueChangeReason;
  changedBy: UserDto | null;
  testRunId: string | null;
  createdAt: string;
}

export interface IssueDetailDto extends IssueDto {
  occurrences: IssueOccurrenceDto[];
  comments: IssueCommentDto[];
  history: IssueHistoryDto[];
}

/** POST /issues/:id/explain — a plain-language explanation and fix steps (P12-03, D-067). */
export interface IssueExplanationDto {
  explanation: string;
  steps: string[];
  model: string;
  /** Explained before: answered from the cache at no cost. */
  cached: boolean;
}

/** POST /projects/:id/products/description-suggestion — a better description (P12-03, D-068). */
export interface DescriptionSuggestionDto {
  /** Plain text: paragraphs separated by blank lines. */
  description: string;
  changes: string[];
  /** What shoppers would need that the store's data doesn't say: to add by hand. */
  missing: string[];
  /** Figures in the suggestion that the product's data doesn't hold: check before using. */
  checkFigures: string[];
  model: string;
  cached: boolean;
}

/** GET /projects/:id/link-suggestions — "link these words to that page" (P12-03, D-069). */
export interface LinkSuggestionDto {
  id: string;
  source: { kind: CatalogKind; title: string; path: string };
  target: { kind: CatalogKind; title: string; path: string; reason: 'ORPHAN' | 'DEEP' };
  anchorText: string;
  excerpt: string;
  reason: string;
  model: string;
  status: LinkSuggestionStatus;
  decidedAt: string | null;
  updatedAt: string;
}

export interface BulkUpdateResultDto {
  updated: number;
}

export interface RuleExecutionDto {
  ruleId: string;
  /** Second segment of the rule id (`seo.title.missing` → `title`), for grouping checks by area. */
  area: string;
  title: string;
  description: string;
  recommendation: string;
  module: AuditModule;
  scope: RuleScope;
  severity: Severity;
  findingType: FindingType;
  /** Judged by AI: its findings are advice, never failing checks (P12-04). */
  advisory: boolean;
  status: RuleExecutionStatus;
  applicable: number;
  failed: number;
  /** Issues this rule raised in the run (informational ones included). */
  findings: number;
  error: string | null;
}

export interface ModuleSummaryDto {
  module: AuditModule;
  /** 0–100; null when no applicable weighted checks ran. */
  score: number | null;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  findingsBySeverity: SeverityCounts;
}

/** Where a module stands in a run; modules that weren't selected are NOT_RUN, never "0". */
export type ModuleState =
  | 'NOT_RUN'
  | 'PENDING'
  | 'RUNNING'
  | 'SCORED'
  | 'FAILED'
  | 'SKIPPED'
  | 'CANCELLED';

export interface ModuleCardDto {
  module: AuditModule;
  state: ModuleState;
  summary: ModuleSummaryDto | null;
  /** Failure or skip reason. */
  message: string | null;
}

export interface RunResultsDto {
  testRunId: string;
  projectId: string;
  status: TestRunStatus;
  overallScore: number | null;
  modules: ModuleCardDto[];
  issues: {
    /** Active issues (open, in progress, reopened) detected in this run. */
    detected: number;
    /** Issues first seen in this run. */
    new: number;
    /** Issues this run verified as fixed. */
    resolved: number;
    bySeverity: SeverityCounts;
  };
}

export interface ModuleResultsDto {
  testRunId: string;
  projectId: string;
  module: AuditModule;
  card: ModuleCardDto;
  executions: RuleExecutionDto[];
  /** Facts of the module's job — one entry per sub-module job for CONTENT. */
  facts: ModuleFacts[];
  /** Sub-module jobs (CONTENT): state and score of each, in pipeline order. */
  jobs: ModuleJobDto[];
}

export interface ModuleJobDto {
  jobType: string;
  status: TestJobStatus;
  score: number | null;
  message: string | null;
}

// ---------- store integration ----------

export interface SyncRunDto {
  id: string;
  status: SyncRunStatus;
  trigger: SyncTrigger;
  testRunId: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  counts: StoreDataCounts | null;
  errorMessage: string | null;
}

/** Never contains tokens or secrets. */
export interface StoreConnectionDto {
  provider: 'SHOPIFY';
  mode: StoreConnectionMode;
  status: StoreConnectionStatus;
  statusMessage: string | null;
  shopDomain: string;
  shop: Omit<ShopInfo, 'externalId'> | null;
  scopes: string[];
  missingScopes: string[];
  /** True when the connection uses this project's own app credentials (per-client app). */
  usesProjectApp: boolean;
  connectedAt: string;
  tokenExpiresAt: string | null;
  lastSync: SyncRunDto | null;
}

export interface StoreOverviewDto {
  connection: StoreConnectionDto | null;
  /** Whether the platform app is configured, so OAuth works without per-project credentials. */
  platformAppAvailable: boolean;
  /** When findings about the disconnected store's records are erased; null while it is connected. */
  erasureDueAt: string | null;
  /** Where the platform's requests to Shopify come from, for the app's IP allowlist; may be empty. */
  outboundAddresses: readonly string[];
  counts: StoreDataCounts;
  /** Completion time of the sync the stored data comes from. */
  snapshotAt: string | null;
}

export interface OAuthStartDto {
  authorizeUrl: string;
}

export interface StoreProductDto {
  id: string;
  externalId: string;
  title: string;
  handle: string;
  status: ProductStatus;
  vendor: string | null;
  productType: string | null;
  variantCount: number;
  mediaCount: number;
  totalInventory: number | null;
  onlineStoreUrl: string | null;
  updatedAt: string;
}

export interface StoreCollectionDto {
  id: string;
  externalId: string;
  title: string;
  handle: string;
  collectionType: CollectionType;
  productCount: number;
  updatedAt: string;
}

export interface StoreArticleDto {
  id: string;
  externalId: string;
  blogTitle: string;
  title: string;
  handle: string;
  author: string | null;
  isPublished: boolean;
  publishedAt: string | null;
  updatedAt: string;
}

export interface StorePageDto {
  id: string;
  externalId: string;
  title: string;
  handle: string;
  isPublished: boolean;
  publishedAt: string | null;
  updatedAt: string;
}

export interface StoreLocationDto {
  id: string;
  externalId: string;
  name: string;
  isActive: boolean;
  fulfillsOnlineOrders: boolean;
  countryCode: string | null;
  city: string | null;
  inventoryLevelCount: number;
}

// ---------- rule settings (P4-01) ----------

export interface RuleCatalogDto {
  id: string;
  module: AuditModule;
  category: IssueCategory;
  severity: Severity;
  findingType: FindingType;
  scope: RuleScope;
  title: string;
  description: string;
  recommendation: string;
  weight: number;
  confidence: number;
  /** Judged by AI (P12-04): no weight in the score, and never CRITICAL. */
  advisory: boolean;
  /** False for opt-in checks ("where applicable"). */
  defaultEnabled: boolean;
  /** Default tunables, or null when the rule has none. */
  defaultOptions: Record<string, unknown> | null;
  /** How each tunable is edited (from the rule's options schema), or null when it has none. */
  optionEditors: Record<string, RuleOptionEditor> | null;
}

/**
 * Editors for rule tunables: plain inputs, one value per line, JSON for structured values, and
 * dedicated editors (collection membership expectations, P8-06).
 */
export type RuleOptionEditor =
  | 'number'
  | 'boolean'
  | 'text'
  | 'list'
  | 'json'
  | 'collection-expectations';

/** A rule as one project runs it: catalogue defaults plus the project's override. */
export interface ProjectRuleDto extends RuleCatalogDto {
  override: RuleOverride | null;
  enabled: boolean;
  effectiveSeverity: Severity;
  effectiveWeight: number;
  effectiveOptions: Record<string, unknown> | null;
}

// ---------- browser captures (P5) ----------

export interface UiCaptureDto {
  id: string;
  pageUrl: string;
  pageType: PageType;
  viewport: string;
  width: number;
  height: number;
  httpStatus: number | null;
  error: string | null;
  hasScreenshot: boolean;
  /** Stored screenshot size (height capped) and the full page height, in CSS px. */
  imageWidth: number | null;
  imageHeight: number | null;
  fullHeight: number | null;
  durationMs: number;
  /** UI issues of this page × viewport detected in the run, AI advice left out. */
  findings: number;
  consoleErrors: number;
  failedRequests: number;
  /** This capture is the accepted look of its page × viewport. */
  isBaseline: boolean;
  /** Comparison with the baseline (null for the first capture of a page × viewport). */
  visual: {
    baselineCaptureId: string;
    baselineTestRunId: string;
    changedRatio: number;
    hasDiff: boolean;
    /** The baseline screenshot's size (CSS px): the diff covers what both screenshots share. */
    baselineSize: { width: number; height: number } | null;
    /** Where it changed, largest change first (CSS px). */
    regions: VisualRegion[];
    /** The AI's reading of the change (P12-03), when an audit with AI asked for one. */
    review: VisualReview | null;
  } | null;
  /** Its reference design (P10-03); null when the audit had none for this page and screen. */
  design: {
    name: string;
    /** In how many ways the page differs from it, as the project's rules judge. */
    differences: number;
    /** Why they couldn't be compared, if they couldn't. */
    problem: string | null;
    /** False when the design seems to show something else. */
    alike: boolean;
    /** The design laid over the page can be shown. */
    hasPicture: boolean;
  } | null;
}

/** One capture with its UI findings and the boxes to draw over the screenshot. */
export interface UiCaptureDetailDto {
  capture: UiCaptureDto;
  /** The page next to its reference design, difference by difference (P10-03). */
  design: DesignComparison | null;
  findings: {
    issueId: string;
    ruleId: string;
    title: string;
    detail: string | null;
    severity: Severity;
    findingType: FindingType;
    /** Suggested by an AI review (P12-04). */
    advisory: boolean;
    boxes: { x: number; y: number; width: number; height: number; label: string }[];
  }[];
}

export interface UxResultDto {
  id: string;
  testId: string;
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
  hasScreenshot: boolean;
  /** A recording of the journey, kept for failed tests only (P9-07). */
  hasVideo: boolean;
  details: string[];
  /** The variant matrix (P9-01), on the `variant.matrix` result only. */
  variantMatrix: VariantMatrixDto | null;
}

// ---------- comparison, reports, sharing, schedules, invitations (Phase 6) ----------

export interface ComparisonIssueDto {
  id: string;
  ruleId: string;
  module: AuditModule;
  severity: Severity;
  title: string;
  pageUrl: string | null;
}

/** Two audits of one project side by side (P6-01). */
/** One URL whose SEO state changed between two audits (P7-05). */
export interface SeoChange {
  url: string;
  before: string | null;
  after: string | null;
}

/** Page-level SEO changes between two audits, from their page snapshots (P7-05). */
export interface SeoChangesDto {
  /** False when either audit predates recorded statuses: errors and indexability can't be compared. */
  statusesKnown: boolean;
  pages: { before: number; after: number };
  /** Full counts; each list below keeps the first 50. */
  totals: {
    newErrors: number;
    recovered: number;
    lostIndexability: number;
    gainedIndexability: number;
    titleChanges: number;
    descriptionChanges: number;
    canonicalChanges: number;
    newPages: number;
    missingPages: number;
  };
  newErrors: SeoChange[];
  recovered: SeoChange[];
  lostIndexability: SeoChange[];
  gainedIndexability: SeoChange[];
  titleChanges: SeoChange[];
  descriptionChanges: SeoChange[];
  canonicalChanges: SeoChange[];
  newPages: string[];
  missingPages: string[];
  /** Missing pages are only reported when both crawls covered the whole site. */
  missingPagesJudged: boolean;
}

export interface RunComparisonDto {
  current: { id: string; createdAt: string; overallScore: number | null };
  previous: { id: string; createdAt: string; overallScore: number | null } | null;
  scores: {
    module: AuditModule;
    current: number | null;
    previous: number | null;
    delta: number | null;
  }[];
  issues: {
    new: number;
    fixed: number;
    reopened: number;
    unchanged: number;
    /** Actionable issues (no INFO) by severity in each audit. */
    bySeverity: { current: SeverityCounts; previous: SeverityCounts | null };
  };
  /** Most severe new / fixed issues (up to 20 each). */
  newIssues: ComparisonIssueDto[];
  fixedIssues: ComparisonIssueDto[];
  store: {
    products: { current: number | null; previous: number | null };
    variants: { current: number | null; previous: number | null };
    collections: { current: number | null; previous: number | null };
    articles: { current: number | null; previous: number | null };
    /** Available units per location (from the inventory audit facts). */
    inventory: { location: string; current: number | null; previous: number | null }[];
  } | null;
  /** Page-level SEO changes; null without an earlier audit with crawled pages. */
  seo: SeoChangesDto | null;
}

export interface ReportDto {
  id: string;
  testRunId: string;
  scope: ReportScope;
  status: ReportStatus;
  sizeBytes: number | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ShareLinkDto {
  id: string;
  testRunId: string;
  scope: ReportScope;
  expiresAt: string;
  revokedAt: string | null;
  viewCount: number;
  lastViewedAt: string | null;
  createdAt: string;
  active: boolean;
}

/** Returned once, when a link is created: the token never comes back. */
export interface CreatedShareLinkDto extends ShareLinkDto {
  url: string;
}

export interface AuditScheduleDto {
  frequency: ScheduleFrequency;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  hourUtc: number;
  modules: AuditModule[];
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunId: string | null;
  lastError: string | null;
}

/** GET /projects/:id/schedule: `schedule` stays null until one is created. */
export interface ProjectScheduleDto {
  schedule: AuditScheduleDto | null;
}

export interface NotificationSettingsDto {
  onCompletion: boolean;
  onNewCritical: boolean;
  emails: string[];
}

export interface InvitationDto {
  id: string;
  email: string;
  role: MemberRole;
  expiresAt: string;
  createdAt: string;
  invitedBy: string | null;
}

/** What an invitee sees before accepting. */
export interface InvitationPreviewDto {
  organizationName: string;
  email: string;
  role: MemberRole;
  expired: boolean;
}

/** GET /organizations/:id/ai/usage — this month's AI spend against the budget (P12-02). */
export interface AiUsageDto {
  /** AI runs: the platform has a provider and the workspace's plan includes it. */
  enabled: boolean;
  /** The workspace's plan includes AI (D-073). */
  includedInPlan: boolean;
  /** Start of the month counted (UTC). */
  monthStart: string;
  /** In US dollars. */
  spentUsd: number;
  budgetUsd: number;
  /** The workspace's own monthly budget; null when the platform default applies. */
  customBudgetUsd: number | null;
  /** The most the plan allows a month; null: no cap of the plan's own. */
  planBudgetUsd: number | null;
  /** Requests sent to the provider, failed ones included. */
  calls: number;
  /** Answers served from the cache, without a request. */
  cachedCalls: number;
  failedCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  byTask: { task: AiTask; model: string; calls: number; cachedCalls: number; spentUsd: number }[];
  /** Data only the store's admin sees may be sent (the provider's terms are confirmed, D-026). */
  privateDataAllowed: boolean;
}

/** GET /organizations/:id/plan — what the workspace's plan covers and this month's use (D-073). */
export interface PlanUsageDto {
  plan: Plan & { id: string };
  /** The month counted, UTC: from its first day to the first day of the next one. */
  monthStart: string;
  monthEnd: string;
  /** Stores the plan counts: projects that aren't archived. */
  stores: number;
  members: number;
  pendingInvitations: number;
  /** Use of audits started this month. */
  month: UsageTotals;
  aiTokens: number;
  /** Every store counted, most audits first. */
  byStore: ({ projectId: string; name: string; domain: string } & UsageTotals)[];
}

export interface UsageTotals {
  /** Audits that brought results; failed ones don't count against the plan. */
  audits: number;
  pages: number;
  /** Time the UI, UX and local performance checks kept a browser busy. */
  browserMinutes: number;
}

/** The workspace's Figma account (D-056); the token itself is never sent back. */
export interface FigmaConnectionDto {
  status: FigmaConnectionStatus;
  /** Why Figma refused the token, once it did. */
  statusMessage: string | null;
  /** The Figma account the token belongs to. */
  handle: string;
  connectedAt: string;
}

/** One screen of a design file. */
export interface FigmaFrameDto {
  id: string;
  /** Figma's id for the frame. */
  nodeId: string;
  name: string;
  page: string;
  section: string | null;
  width: number;
  height: number;
  /** Chosen for comparison: its render is downloaded and kept. */
  selected: boolean;
  /** Painting layers read from it. */
  layers: number;
  /** The stored render (cut at the image format's height limit); `current` once it shows the file's version. */
  image: { width: number; height: number; current: boolean } | null;
}

export interface FigmaFileDto {
  id: string;
  fileKey: string;
  name: string;
  /** The link it was added with. */
  link: string;
  /** Figma's version id of the frames we hold; null before the first read. */
  version: string | null;
  status: FigmaFileStatus;
  /** Why the last sync failed. */
  error: string | null;
  /** When Figma's request limit lets the next sync through. */
  retryAt: string | null;
  syncedAt: string | null;
  frames: FigmaFrameDto[];
}

/** GET /projects/:id/design */
export interface ProjectDesignDto {
  connection: FigmaConnectionDto | null;
  files: FigmaFileDto[];
  /** How many frames a file may have chosen (`FIGMA_MAX_SELECTED_FRAMES`). */
  maxSelectedFrames: number;
  /** What each kind of page is compared with, and the screen sizes it can be set for. */
  references: DesignReferenceDto[];
  viewports: NamedViewport[];
  /** Frames that look right for what has no reference yet. */
  suggestions: DesignSuggestionDto[];
}
