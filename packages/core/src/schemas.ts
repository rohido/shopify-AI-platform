import { z } from 'zod';
import { LINK_SUGGESTION_STATUSES } from './ai.js';
import { SHOPIFY_STORE_DOMAIN } from './constants.js';
import {
  AUDIT_MODULES,
  FINDING_TYPES,
  ISSUE_CATEGORIES,
  ISSUE_STATUSES,
  MEMBER_ROLES,
  PAGE_TYPES,
  PLATFORMS,
  PRODUCT_STATUSES,
  PROJECT_ENVIRONMENTS,
  PROJECT_STATUSES,
  REPORT_SCOPES,
  SCHEDULE_FREQUENCIES,
  SEVERITIES,
} from './enums.js';
import { SECURITY_SCAN_LEVELS } from './security-scan.js';
import { normalizeWebsiteUrl, WebsiteUrlError } from './url.js';

// ---------- common ----------

export const idParamSchema = z.uuid({ message: 'Invalid id' });

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address' }).max(254));

const nameSchema = z.string().trim().min(1, 'Required').max(100, 'Keep it under 100 characters');

/** Accepts what users type ("shop.com", "https://www.shop.com/collections/x") → canonical origin. */
export const websiteUrlSchema = z
  .string()
  .trim()
  .min(1, 'Required')
  .transform((value, ctx) => {
    try {
      return normalizeWebsiteUrl(value).url;
    } catch (error) {
      ctx.issues.push({
        code: 'custom',
        message: error instanceof WebsiteUrlError ? error.message : 'Invalid website address',
        input: value,
      });
      return z.NEVER;
    }
  });

// ---------- auth ----------

const newPasswordSchema = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(128, 'Use at most 128 characters');
const ownPasswordSchema = z.string().min(1, 'Required').max(128);

export const registerSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: newPasswordSchema,
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  password: ownPasswordSchema,
});
export type LoginInput = z.infer<typeof loginSchema>;

// ---------- one's own account ----------

export const updateAccountSchema = z.object({ name: nameSchema });
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;

export const changePasswordSchema = z.object({
  currentPassword: ownPasswordSchema,
  newPassword: newPasswordSchema,
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const forgotPasswordSchema = z.object({ email: emailSchema });
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

/** The token comes from the link in the email. */
export const resetPasswordSchema = z.object({
  token: z.string().min(1).max(200),
  password: newPasswordSchema,
});
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** Deleting an account asks for its password: a session left open isn't enough. */
export const deleteAccountSchema = z.object({ password: ownPasswordSchema });
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;

// ---------- organizations ----------

export const createOrganizationSchema = z.object({ name: nameSchema });
export type CreateOrganizationInput = z.infer<typeof createOrganizationSchema>;

/** Renaming keeps the slug: the operator's commands and logs refer to it. */
export const updateOrganizationSchema = z.object({ name: nameSchema });
export type UpdateOrganizationInput = z.infer<typeof updateOrganizationSchema>;

/** Deleting a workspace asks for its name, so nobody deletes the wrong one. */
export const deleteOrganizationSchema = z.object({ name: z.string().trim() });
export type DeleteOrganizationInput = z.infer<typeof deleteOrganizationSchema>;

export const addMemberSchema = z.object({
  email: emailSchema,
  role: z.enum(MEMBER_ROLES).default('MEMBER'),
});
export type AddMemberInput = z.infer<typeof addMemberSchema>;

export const updateMemberSchema = z.object({ role: z.enum(MEMBER_ROLES) });
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

// ---------- projects & audit configuration ----------

export const viewportSchema = z.object({
  name: z.string().trim().min(1).max(30).optional(),
  width: z.number().int().min(320).max(3840),
  height: z.number().int().min(320).max(4320),
});
export type Viewport = z.infer<typeof viewportSchema>;

export const DEFAULT_VIEWPORTS: readonly Viewport[] = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 },
];

/** Audit settings stored per project and overridable per run (PRD §15.10, §19 defaults). */
/** Per-project tuning of one audit rule (PRD §6.10/§12.6: rules and scoring are configurable). */
export const ruleOverrideSchema = z.object({
  enabled: z.boolean().optional(),
  severity: z.enum(SEVERITIES).optional(),
  weight: z.number().min(0).max(10).optional(),
  /** Rule-specific tunables (e.g. title length range); validated by the rule's own schema. */
  options: z.record(z.string(), z.unknown()).optional(),
});
export type RuleOverride = z.infer<typeof ruleOverrideSchema>;

export const ruleIdParamSchema = z
  .string()
  .max(120)
  .regex(/^[a-z]+(?:\.[a-z0-9_]+)+$/, 'Unknown rule id');

export const ruleOverridesSchema = z.record(ruleIdParamSchema, ruleOverrideSchema);
export type RuleOverrides = z.infer<typeof ruleOverridesSchema>;

/** Every audit setting, without defaults: those live in `DEFAULT_AUDIT_CONFIGURATION` only. */
const auditConfigurationFields = z.object({
  maxPages: z.number().int().min(1).max(5000),
  maxDepth: z.number().int().min(0).max(10),
  viewports: z.array(viewportSchema).min(1).max(6),
  includeExternalLinks: z.boolean(),
  /** Compare pages with the project's reference designs (P10-03), where it has any. */
  enableFigmaComparison: z.boolean(),
  /** Regions whose look changes by itself, as CSS selectors: left out of screenshot comparisons. */
  maskSelectors: z.array(z.string().trim().min(1).max(200)).max(20),
  enableShopifyDataAudit: z.boolean(),
  enableInventoryAudit: z.boolean(),
  enableContentRelationshipAudit: z.boolean(),
  enableSecurityAudit: z.boolean(),
  /** AI explanations and content review (Phase 12); they run only when the platform has a provider. */
  enableAiAnalysis: z.boolean(),
  /** AI review of the first screen of sampled pages (D-071): opt-in, and only with AI analysis on. */
  enableAiUxReview: z.boolean(),
  /** How far security checks may go (D-057); the server lowers or refuses what the domain doesn't allow. */
  securityScanLevel: z.enum(SECURITY_SCAN_LEVELS),
  /** Browser work runs on sampled templates (D-020): pages per page type, and a total cap. */
  samplesPerPageType: z.number().int().min(1).max(10),
  maxSampledPages: z.number().int().min(1).max(50),
  rules: ruleOverridesSchema,
});
export type AuditConfiguration = z.infer<typeof auditConfigurationFields>;

export const DEFAULT_AUDIT_CONFIGURATION: AuditConfiguration = {
  maxPages: 200,
  maxDepth: 5,
  viewports: [...DEFAULT_VIEWPORTS],
  includeExternalLinks: true,
  enableFigmaComparison: true,
  maskSelectors: [],
  enableShopifyDataAudit: true,
  enableInventoryAudit: true,
  enableContentRelationshipAudit: true,
  enableSecurityAudit: true,
  enableAiAnalysis: true,
  enableAiUxReview: false,
  securityScanLevel: 'PASSIVE',
  samplesPerPageType: 2,
  maxSampledPages: 15,
  rules: {},
};

const { shape: fields } = auditConfigurationFields;
/** A run's stored configuration; settings added since an older run was stored read as their default. */
export const auditConfigurationSchema = auditConfigurationFields.extend({
  maskSelectors: fields.maskSelectors.default(DEFAULT_AUDIT_CONFIGURATION.maskSelectors),
  enableAiAnalysis: fields.enableAiAnalysis.default(DEFAULT_AUDIT_CONFIGURATION.enableAiAnalysis),
  enableAiUxReview: fields.enableAiUxReview.default(DEFAULT_AUDIT_CONFIGURATION.enableAiUxReview),
  securityScanLevel: fields.securityScanLevel.default(
    DEFAULT_AUDIT_CONFIGURATION.securityScanLevel,
  ),
  samplesPerPageType: fields.samplesPerPageType.default(
    DEFAULT_AUDIT_CONFIGURATION.samplesPerPageType,
  ),
  maxSampledPages: fields.maxSampledPages.default(DEFAULT_AUDIT_CONFIGURATION.maxSampledPages),
  rules: fields.rules.default(DEFAULT_AUDIT_CONFIGURATION.rules),
});

/**
 * Project settings and per-run overrides: only what was given. Built from the fields without
 * defaults, because zod fills a default in even where `partial()` made the field optional, and a
 * layer that carries defaults would silently undo the settings below it.
 */
export const partialAuditConfigurationSchema = auditConfigurationFields.partial();
export type PartialAuditConfiguration = z.infer<typeof partialAuditConfigurationSchema>;

export const createProjectSchema = z.object({
  name: nameSchema,
  websiteUrl: websiteUrlSchema,
  platform: z.enum(PLATFORMS).default('SHOPIFY'),
  environment: z.enum(PROJECT_ENVIRONMENTS).default('PRODUCTION'),
  configuration: partialAuditConfigurationSchema.default({}),
});
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const updateProjectSchema = z.object({
  name: nameSchema.optional(),
  websiteUrl: websiteUrlSchema.optional(),
  environment: z.enum(PROJECT_ENVIRONMENTS).optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
  configuration: partialAuditConfigurationSchema.optional(),
  /** Write-only. A string sets/replaces the storefront password, null removes it. */
  storefrontPassword: z.string().min(1, 'Required').max(200).nullable().optional(),
  /**
   * Write-only. The merchant's crawler access signature (P9-09): the values of the
   * `Signature-Input` and `Signature` headers. Null removes it.
   */
  crawlerSignature: z
    .object({
      signatureInput: z.string().trim().min(1, 'Required').max(2_000),
      signature: z.string().trim().min(1, 'Required').max(2_000),
    })
    .nullable()
    .optional(),
});
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

// ---------- pages ----------

export const PAGE_STATUS_FILTERS = ['2xx', '3xx', '4xx', '5xx', 'error'] as const;

export const listPagesQuerySchema = paginationQuerySchema.extend({
  type: z.enum(PAGE_TYPES).optional(),
  status: z.enum(PAGE_STATUS_FILTERS).optional(),
  q: z.string().trim().max(200).optional(),
});
export type ListPagesQuery = z.infer<typeof listPagesQuerySchema>;

// ---------- test runs ----------

export const createTestRunSchema = z.object({
  modules: z
    .array(z.enum(AUDIT_MODULES))
    .min(1, 'Select at least one module')
    .transform((modules) => [...new Set(modules)]),
  configuration: partialAuditConfigurationSchema.default({}),
  /** An admin confirms `ACTIVE_SCAN_CONSENT` for this audit (needed for `AUTHORIZED_ACTIVE`). */
  activeScanConsent: z.boolean().default(false),
});
export type CreateTestRunInput = z.infer<typeof createTestRunSchema>;

export const listTestRunsQuerySchema = paginationQuerySchema.extend({
  projectId: z.uuid().optional(),
});
export type ListTestRunsQuery = z.infer<typeof listTestRunsQuerySchema>;

/** Merges defaults ← stored project settings ← per-run overrides (later layers win). */
export function resolveAuditConfiguration(
  ...layers: readonly PartialAuditConfiguration[]
): AuditConfiguration {
  const merged: Record<string, unknown> = { ...DEFAULT_AUDIT_CONFIGURATION };
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer)) {
      if (value !== undefined) {
        merged[key] = value;
      }
    }
  }
  return auditConfigurationSchema.parse(merged);
}

// ---------- issues ----------

/** ACTIVE = still needs work (open, in progress, reopened); RESOLVED = fixed or verified. */
export const ISSUE_STATUS_FILTERS = [...ISSUE_STATUSES, 'ACTIVE', 'RESOLVED'] as const;
export type IssueStatusFilter = (typeof ISSUE_STATUS_FILTERS)[number];

/** severity = most severe first; recent/oldest = by last detection; occurrences = most runs first. */
export const ISSUE_SORTS = ['severity', 'recent', 'oldest', 'occurrences'] as const;
export type IssueSort = (typeof ISSUE_SORTS)[number];

export const listIssuesQuerySchema = paginationQuerySchema.extend({
  projectId: z.uuid().optional(),
  testRunId: z.uuid().optional(),
  module: z.enum(AUDIT_MODULES).optional(),
  category: z.enum(ISSUE_CATEGORIES).optional(),
  severity: z.enum(SEVERITIES).optional(),
  findingType: z.enum(FINDING_TYPES).optional(),
  status: z.enum(ISSUE_STATUS_FILTERS).optional(),
  ruleId: z
    .string()
    .regex(/^[a-z]+(?:\.[a-z0-9_]+)+$/)
    .optional(),
  /** Exact page URL (issues about one page). */
  pageUrl: z.string().max(2048).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(ISSUE_SORTS).default('severity'),
});
export type ListIssuesQuery = z.infer<typeof listIssuesQuerySchema>;

export const updateIssueSchema = z
  .object({
    status: z.enum(ISSUE_STATUSES).optional(),
    assigneeId: z.uuid().nullable().optional(),
  })
  .refine((value) => value.status !== undefined || value.assigneeId !== undefined, {
    message: 'Nothing to update',
  });
export type UpdateIssueInput = z.infer<typeof updateIssueSchema>;

export const bulkUpdateIssuesSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(200),
  status: z.enum(ISSUE_STATUSES),
});
export type BulkUpdateIssuesInput = z.infer<typeof bulkUpdateIssuesSchema>;

export const issueCommentSchema = z.object({
  body: z.string().trim().min(1, 'Write something first').max(5000),
});
export type IssueCommentInput = z.infer<typeof issueCommentSchema>;

export const moduleParamSchema = z.enum(AUDIT_MODULES);

// ---------- store integration ----------

const STORE_DOMAIN_SUFFIX = `.${SHOPIFY_STORE_DOMAIN}`;
const STORE_DOMAIN = new RegExp(
  `^[a-z0-9][a-z0-9-]{0,62}${STORE_DOMAIN_SUFFIX.replaceAll('.', '\\.')}$`,
);

/** Accepts `store`, `store.myshopify.com` or a pasted admin/storefront URL on that domain. */
export const shopDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => value.replace(/^https?:\/\//, '').replace(/[/?#].*$/, ''))
  .transform((value) =>
    value.endsWith(STORE_DOMAIN_SUFFIX) ? value : `${value}${STORE_DOMAIN_SUFFIX}`,
  )
  .pipe(z.string().regex(STORE_DOMAIN, `Enter the store’s ${SHOPIFY_STORE_DOMAIN} domain`));

const clientIdSchema = z.string().trim().min(8, 'Paste the app’s client ID').max(100);
const clientSecretSchema = z.string().trim().min(8, 'Paste the app’s client secret').max(200);

/** OAuth through the platform app, or through a per-client app when its credentials are given. */
export const startShopifyOAuthSchema = z
  .object({
    shopDomain: shopDomainSchema,
    clientId: clientIdSchema.optional(),
    clientSecret: clientSecretSchema.optional(),
  })
  .refine((value) => (value.clientId === undefined) === (value.clientSecret === undefined), {
    message: 'Provide both the client ID and the client secret',
    path: ['clientSecret'],
  });
export type StartShopifyOAuthInput = z.infer<typeof startShopifyOAuthSchema>;

/** App and store in the same Shopify organization (client credentials grant). */
export const connectShopifyClientCredentialsSchema = z.object({
  shopDomain: shopDomainSchema,
  clientId: clientIdSchema,
  clientSecret: clientSecretSchema,
});
export type ConnectShopifyClientCredentialsInput = z.infer<
  typeof connectShopifyClientCredentialsSchema
>;

/** An existing legacy admin-created custom app's Admin API access token. */
export const connectShopifyTokenSchema = z.object({
  shopDomain: shopDomainSchema,
  accessToken: z
    .string()
    .trim()
    .regex(
      /^shp[a-z]{2}_[A-Za-z0-9]{32,}$/,
      'Paste the Admin API access token (starts with shpat_)',
    ),
});
export type ConnectShopifyTokenInput = z.infer<typeof connectShopifyTokenSchema>;

export const listStoreProductsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(PRODUCT_STATUSES).optional(),
  q: z.string().trim().max(200).optional(),
});
export type ListStoreProductsQuery = z.infer<typeof listStoreProductsQuerySchema>;

export const listStoreItemsQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().max(200).optional(),
});
export type ListStoreItemsQuery = z.infer<typeof listStoreItemsQuerySchema>;

/** Store data CSV exports (P4-08). */
export const STORE_EXPORT_KINDS = [
  'products',
  'variants',
  'inventory',
  'collections',
  'articles',
] as const;
export type StoreExportKind = (typeof STORE_EXPORT_KINDS)[number];
export const storeExportKindSchema = z.enum(STORE_EXPORT_KINDS);

// ---------- reports, sharing, schedules, notifications, invitations (Phase 6) ----------

export const createReportSchema = z.object({ scope: z.enum(REPORT_SCOPES).default('EXECUTIVE') });
export type CreateReportInput = z.infer<typeof createReportSchema>;

export const reportScopeQuerySchema = z.object({
  scope: z.enum(REPORT_SCOPES).default('EXECUTIVE'),
});
export type ReportScopeQuery = z.infer<typeof reportScopeQuerySchema>;

export const createShareLinkSchema = z.object({
  scope: z.enum(REPORT_SCOPES).default('EXECUTIVE'),
  expiresInDays: z.number().int().min(1).max(90).default(14),
});
export type CreateShareLinkInput = z.infer<typeof createShareLinkSchema>;

/** Share and invitation tokens: 32 random bytes, base64url. */
export const tokenParamSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid link');

export const comparisonQuerySchema = z.object({ against: z.uuid().optional() });
export type ComparisonQuery = z.infer<typeof comparisonQuerySchema>;

export const auditScheduleSchema = z
  .object({
    frequency: z.enum(SCHEDULE_FREQUENCIES),
    dayOfWeek: z.number().int().min(0).max(6).nullable().default(null),
    dayOfMonth: z.number().int().min(1).max(28).nullable().default(null),
    hourUtc: z.number().int().min(0).max(23),
    modules: z.array(z.enum(AUDIT_MODULES)).min(1),
    enabled: z.boolean().default(true),
  })
  .refine(
    ({ frequency, dayOfWeek, dayOfMonth }) =>
      frequency === 'DAILY' || (frequency === 'WEEKLY' ? dayOfWeek : dayOfMonth) !== null,
    {
      message: 'Pick the day the audit runs',
      path: ['frequency'],
    },
  );
export type AuditScheduleInput = z.infer<typeof auditScheduleSchema>;

export const notificationSettingsSchema = z.object({
  onCompletion: z.boolean(),
  onNewCritical: z.boolean(),
  emails: z.array(emailSchema).max(20),
});
export type NotificationSettingsInput = z.infer<typeof notificationSettingsSchema>;

export const createInvitationSchema = z.object({
  email: emailSchema,
  role: z.enum(MEMBER_ROLES).exclude(['OWNER']),
});
export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

/** A Figma personal access token (D-056), pasted from Figma's settings. */
export const connectFigmaSchema = z.object({
  token: z
    .string()
    .trim()
    .min(20, 'Paste the personal access token Figma showed you')
    .max(300)
    .regex(/^[\x21-\x7e]+$/, 'Paste the token exactly as Figma shows it'),
});
export type ConnectFigmaInput = z.infer<typeof connectFigmaSchema>;

/** PATCH /projects/:id/link-suggestions/:sid — accept, dismiss or reopen a suggestion. */
export const updateLinkSuggestionSchema = z.object({
  status: z.enum(LINK_SUGGESTION_STATUSES),
});
export type UpdateLinkSuggestionInput = z.infer<typeof updateLinkSuggestionSchema>;

/** POST /projects/:id/products/description-suggestion: which product (its platform id). */
export const descriptionSuggestionSchema = z.object({
  externalId: z.string().trim().min(1).max(255),
});
export type DescriptionSuggestionInput = z.infer<typeof descriptionSuggestionSchema>;

/** PUT /organizations/:id/ai/budget — null goes back to the platform default (P12-02). */
export const updateAiBudgetSchema = z.object({
  monthlyBudgetUsd: z
    .number({ error: 'Enter an amount in US dollars' })
    .min(0, 'Use 0 or more')
    .max(100_000, 'Use at most 100,000')
    .multipleOf(0.01, 'Use whole cents')
    .nullable(),
});
export type UpdateAiBudgetInput = z.infer<typeof updateAiBudgetSchema>;

/** A design file, by the link Figma's web app shows for it. */
export const addFigmaFileSchema = z.object({
  link: z.string().trim().min(1, 'Paste the link to the Figma file').max(2000),
});
export type AddFigmaFileInput = z.infer<typeof addFigmaFileSchema>;

/** The frames of a file chosen for comparison (all others are unchosen). */
export const selectFigmaFramesSchema = z.object({
  frameIds: z.array(z.uuid()).max(1000),
});
export type SelectFigmaFramesInput = z.infer<typeof selectFigmaFramesSchema>;
