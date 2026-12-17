import { isIP } from 'node:net';
import type { LaunchOptions } from '@qa/browser';
import {
  AI_TASKS,
  type AiTask,
  ALL_QUEUES,
  type BillingInterval,
  DEFAULT_PLANS,
  isAiTask,
  isQueueName,
  type Plan,
  planIdSchema,
  planSchema,
  type QueueName,
} from '@qa/core';
import { z } from 'zod';
import { DAY_MS } from '../time/day.js';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Ports, origins and the sender address have no defaults: a guessed value quietly breaks the
  // Origin guard, links in emails or their delivery, so a missing one stops startup instead.
  API_PORT: z.coerce.number().int().min(1).max(65535),
  WEB_ORIGIN: z.url(),
  DATABASE_URL: z.url(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  REDIS_URL: z.url(),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  TRUST_PROXY: z.stringbool().default(false),
  WORKER_QUEUES: z.string().default('*'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
  /** 32 random bytes, base64 — encrypts stored secrets (storefront passwords, integration tokens). */
  ENCRYPTION_KEY: z
    .string()
    .refine(
      (value) => Buffer.from(value, 'base64').length === 32,
      'must be 32 bytes, base64-encoded',
    ),
  /**
   * Where files go (page copies, screenshots, recordings, reports): `file` = ARTIFACTS_DIR, for
   * development or one server with a disk of its own; `s3` = a private bucket.
   */
  ARTIFACTS_DRIVER: z.enum(['file', 's3']).default('file'),
  ARTIFACTS_DIR: z.string().min(1).default('.data/artifacts'),
  S3_BUCKET: z.string().min(3).optional(),
  /** Default: the AWS SDK's own (`AWS_REGION`). */
  S3_REGION: z.string().min(1).optional(),
  /** Storage that speaks S3 outside AWS (Cloudflare R2, MinIO…); leave it out for S3. */
  S3_ENDPOINT: z.url().optional(),
  CRAWLER_USER_AGENT: z
    .string()
    .min(1)
    .default('Mozilla/5.0 (compatible; QAIntelligenceBot/1.0; store quality audit)'),
  /**
   * How long reading a store may take at most: this many minutes, and these seconds for every page
   * the audit may read. Then the audit goes on with the pages it has.
   */
  CRAWL_BASE_MINUTES: z.coerce.number().positive().max(120).default(10),
  CRAWL_SECONDS_PER_PAGE: z.coerce.number().positive().max(60).default(5),
  /** How long an audit may ask whether the links on its pages lead anywhere. */
  LINK_CHECK_MAX_MINUTES: z.coerce.number().positive().max(240).default(10),
  /** Dev only: `host=ip:port,…` routes a public-looking host to a local fixture store. */
  CRAWLER_HOST_OVERRIDES: z.string().default(''),
  /** Public base URL of the app (OAuth redirect + webhook endpoints); defaults to WEB_ORIGIN. */
  PUBLIC_URL: z.url().optional(),
  /** The platform's own Shopify app (public distribution phase, D-027); optional. */
  SHOPIFY_CLIENT_ID: z.string().min(1).optional(),
  SHOPIFY_CLIENT_SECRET: z.string().min(1).optional(),
  /**
   * The addresses this deployment's requests leave from (IPs or CIDR ranges, comma-separated).
   * Shopify wants them on the IP allowlist of every app installed on other organizations' stores
   * (D-074), so people connecting a store are told them.
   */
  OUTBOUND_ADDRESSES: z.string().default(''),
  /** Dev/test only: reach a local mock Shopify over plain HTTP. */
  SHOPIFY_INSECURE_HTTP: z.stringbool().default(false),
  /** Optional Chromium/Chrome binary for browser checks (default: Playwright's headless shell). */
  BROWSER_EXECUTABLE_PATH: z.string().min(1).optional(),
  /** Chromium's own sandbox around what reads the stores' pages. Off only where it can't be had. */
  BROWSER_SANDBOX: z.stringbool().default(true),
  /** Gap between browser page loads on one store host; real stores throttle bursts (D-043). */
  BROWSER_PAGE_INTERVAL_MS: z.coerce.number().int().min(0).max(30_000).default(2_000),
  /**
   * Gap between changes to a store's cart: what brings up its bot check (D-054). Like the page
   * interval, it doubles each time the store refuses the audit.
   */
  BROWSER_CART_INTERVAL_MS: z.coerce.number().int().min(0).max(60_000).default(10_000),
  /**
   * Seconds the browser checks stay away from a store after its first, second… bot check in one
   * audit (D-054); after the last one they give up on it.
   */
  BROWSER_BLOCK_COOLDOWNS_S: z
    .string()
    .regex(/^\d+(,\d+)*$/, 'must be seconds, comma-separated')
    .default('600,900')
    .transform((value) => value.split(',').map(Number)),
  MAIL_FROM: z.string().min(3),
  /**
   * The mail server emails go out through: `smtps://user:password@host:465`, or `smtp://…:587` with
   * STARTTLS. Without one they are written to MAIL_DIR (development only).
   */
  SMTP_URL: z.url({ protocol: /^smtps?$/ }).optional(),
  MAIL_DIR: z.string().min(1).default('.data/mail'),
  /**
   * Free Google Cloud API key with the PageSpeed Insights and Chrome UX Report APIs enabled
   * (P7-04). Without it PageSpeed Insights is not used: keyless calls share an exhausted quota.
   */
  PAGESPEED_API_KEY: z.string().min(10).optional(),
  /**
   * Measure with Lighthouse on the worker when PageSpeed Insights can't (no API key, or a
   * password-protected store): lab metrics only (P7-06).
   */
  LOCAL_LIGHTHOUSE: z.stringbool().default(true),
  /** A page that comes out slow is measured again, up to this often in all; the best run counts (S-019). */
  PERFORMANCE_RUNS: z.coerce.number().int().min(1).max(10).default(3),
  /** No page is measured again once the speed check has taken this long. */
  PERFORMANCE_MAX_MINUTES: z.coerce.number().positive().max(240).default(10),
  /** Figma's REST API (D-056); a local mock (`pnpm --filter @qa/figma mock`) in development. */
  FIGMA_API_URL: z.url().default('https://api.figma.com'),
  /** The largest Figma document or frame render taken in, in MB (D-056). */
  FIGMA_MAX_FILE_MB: z.coerce.number().int().min(1).max(1024).default(64),
  /** How many frames of one design file may be chosen for comparison; each is rendered and kept. */
  FIGMA_MAX_SELECTED_FRAMES: z.coerce.number().int().min(1).max(500).default(30),
  /** The largest screenshot that can be uploaded as a reference design, in MB (P10-02). */
  DESIGN_SCREENSHOT_MAX_MB: z.coerce.number().int().min(1).max(100).default(15),
  /** At the STANDARD scan level: the most of the site's own scripts read per audit (P11-02). */
  SECURITY_SCRIPT_LIMIT: z.coerce.number().int().min(1).max(1000).default(80),
  /** The largest script or source map read, in MB. */
  SECURITY_SCRIPT_MAX_MB: z.coerce.number().int().min(1).max(100).default(5),
  /**
   * A feed of malicious domains (hostnames, or hosts-file lines), refreshed daily; off when unset
   * (P11-04, D-060).
   */
  SECURITY_DOMAIN_BLOCKLIST_URL: z.url().optional(),
  SECURITY_DOMAIN_BLOCKLIST_MAX_MB: z.coerce.number().int().min(1).max(200).default(20),
  /** How many third-party scripts' sizes are asked for per audit (HEAD requests). */
  SECURITY_THIRD_PARTY_SIZE_LIMIT: z.coerce.number().int().min(0).max(1000).default(60),
  /** At the STANDARD scan level: how many likely login pages are read per audit (P11-05). */
  SECURITY_LOGIN_PAGE_LIMIT: z.coerce.number().int().min(0).max(20).default(3),
  /** The AI provider's API key; without one the platform runs without AI (D-026, P12-04). */
  AI_API_KEY: z.string().min(1).optional(),
  /** An OpenAI-compatible API base; Model Studio's international (Singapore) endpoint by default. */
  AI_BASE_URL: z.url().default('https://dashscope-intl.aliyuncs.com/compatible-mode/v1'),
  /** The model every AI task runs on unless AI_TASK_MODELS names another. */
  AI_MODEL: z.string().min(1).default('qwen3.7-flash'),
  /** Per-task models, `TASK=model,…` with tasks from AI_TASKS (e.g. VISUAL_DIFF=qwen3.8-flash). */
  AI_TASK_MODELS: z.string().default(''),
  /** Estimated input tokens one request may have: 32K keeps every request in the cheapest tier. */
  AI_MAX_INPUT_TOKENS: z.coerce.number().int().min(1000).max(1_000_000).default(32_000),
  AI_TIMEOUT_SECONDS: z.coerce.number().int().min(5).max(300).default(60),
  /** Retries of throttled or failed requests (never of invalid answers). */
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  /**
   * JSON object of provider-specific fields sent with every request. Model Studio's Qwen3.7 thinks
   * by default and then can't give structured answers, so thinking is switched off.
   */
  AI_EXTRA_BODY: z.string().default('{"enable_thinking":false}'),
  /**
   * US dollars per million tokens, `model=input/cachedInput/output,…`: Model Studio Singapore,
   * prompt ≤ 32K tier (D-026, checked 2026-11-30). Every model in use needs a price.
   */
  AI_PRICES: z.string().default('qwen3.7-flash=0.03/0.006/0.13,qwen3.8-flash=0.15/0.016/0.47'),
  /** What one audit may spend on AI, in US dollars (P12-02). */
  AI_AUDIT_BUDGET_USD: z.coerce.number().min(0).max(10_000).default(1),
  /** What a workspace may spend on AI per calendar month (UTC) unless it sets its own budget. */
  AI_ORG_MONTHLY_BUDGET_USD: z.coerce.number().min(0).max(100_000).default(5),
  /** Output cap of every request; budgets hold this much until the provider's count arrives. */
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(32_768).default(4096),
  /** Days an answer is reused for unchanged content. */
  AI_CACHE_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  /**
   * Send data only the store's admin sees (drafts, unpublished products, inventory) to the AI
   * provider: off until its data-processing terms are confirmed (D-026).
   */
  AI_PRIVATE_DATA_ALLOWED: z.stringbool().default(false),
  /** AI requests in flight at once per job (P12-03). */
  AI_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  /**
   * Texts an audit's content review sends to the provider at most; unchanged texts come from the
   * cache and don't count. The rest waits for the next audit.
   */
  AI_CONTENT_MAX_REQUESTS: z.coerce.number().int().min(0).max(100_000).default(500),
  /** Minutes an audit's content review may keep asking; after that only the cache answers. */
  AI_CONTENT_MAX_MINUTES: z.coerce
    .number()
    .positive()
    .max(24 * 60)
    .default(10),
  /**
   * An outage never holds an audit up (P12-04): after this many provider failures in a row (no
   * answer, throttled after retries, key or account refused) requests pause for a while, and
   * audits go on without AI.
   */
  AI_OUTAGE_FAILURES: z.coerce.number().int().min(1).max(100).default(3),
  AI_OUTAGE_PAUSE_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  /**
   * Screenshots that changed against their baseline an audit asks the AI to read (P12-03), most
   * changed first; the others keep the plain pixel comparison.
   */
  AI_VISUAL_MAX_CAPTURES: z.coerce.number().int().min(0).max(1_000).default(12),
  /**
   * First screens an audit's AI UX review reads at most (P12-03), in projects that opted in: the
   * default covers home, product, collection and cart on the smallest and the largest viewport.
   */
  AI_UX_MAX_SCREENS: z.coerce.number().int().min(0).max(1_000).default(8),
  /**
   * Plans (D-073): a JSON object of plan id → limits, laid over the built-in plans of D-003. A
   * built-in plan may be changed in part (`{"FREE":{"pagesPerAudit":100}}`); a new one is complete.
   */
  PLANS: z.string().default('{}'),
  /** Plan of workspaces without one of their own: INTERNAL has no limits; a public launch uses FREE. */
  DEFAULT_PLAN: z.string().default('INTERNAL'),
  /** Selling plans through Stripe (D-079); both keys or neither. Off: plans are set by hand. */
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  /**
   * Which Stripe prices belong to which plan: `{"PRO":{"month":"price_…","year":"price_…"}}`. After a
   * price change name the new one first and keep the old, `["price_new","price_old"]`: customers on it
   * keep their plan.
   */
  STRIPE_PRICES: z.string().default('{}'),
  /** Let Stripe Tax work out sales tax (has to be set up in the Stripe account first). */
  STRIPE_TAX: z.stringbool().default(false),
  /** Stripe's API; a local mock in development and tests. */
  STRIPE_API_URL: z.url().default('https://api.stripe.com'),
  /** Days a workspace's first subscription is free. */
  BILLING_TRIAL_DAYS: z.coerce.number().int().min(0).max(90).default(0),
  /**
   * Days between deleting a project or workspace (or a store losing its app) and erasing it for
   * good (D-076). Shopify's terms allow 30 at most for data that came through an app.
   */
  ERASURE_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(14),
  /** Days an audit keeps screenshots, recordings, reports and page details; scores and issues stay. */
  EVIDENCE_RETENTION_DAYS: z.coerce.number().int().min(7).max(3_650).default(180),
  /** Days copies of crawled pages are kept: only the audit itself reads them. */
  PAGE_COPY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3_650).default(14),
  /** When the nightly clean-up runs (cron pattern, UTC). */
  MAINTENANCE_CRON: z
    .string()
    .regex(/^\S+( \S+){4}$/, 'must be a cron pattern with five fields')
    .default('30 2 * * *'),
  /** Which deployment this is (production, staging…), on logs and error reports. */
  DEPLOYMENT_NAME: z.string().min(1).max(50).optional(),
  /** The version running, e.g. the commit it was built from, on logs and error reports. */
  RELEASE: z.string().min(1).max(100).optional(),
  /** Where unexpected errors go: Sentry, or anything that takes its reports. Off when unset. */
  SENTRY_DSN: z.url().optional(),
  /** Operators get one email about failed jobs per interval at most. */
  ALERT_INTERVAL_MINUTES: z.coerce.number().int().min(1).max(1_440).default(15),
  /** When operators are told, and the health check fails: a job waiting this long, … */
  ALERT_QUEUE_WAIT_MINUTES: z.coerce.number().int().min(1).max(10_080).default(60),
  /** … less room than this on the disk, … */
  ALERT_DISK_FREE_PERCENT: z.coerce.number().int().min(0).max(90).default(10),
  /** … or no database backup (*.dump) from the last day in this folder. Unset: not checked. */
  BACKUP_DIR: z.string().min(1).optional(),
  /** Where people reach whoever runs this deployment; shown in emails and legal texts. */
  SUPPORT_EMAIL: z.email().optional(),
  /**
   * Whoever runs this deployment and answers for its data. With a name the app publishes its privacy
   * policy at /privacy (D-082), which then needs the rest of these, too.
   */
  COMPANY_NAME: z.string().min(1).max(200).optional(),
  COMPANY_ADDRESS: z.string().min(1).max(500).optional(),
  /** Who hosts servers, database and files, and in which country. */
  HOSTING_PROVIDER: z.string().min(1).max(200).optional(),
  HOSTING_LOCATION: z.string().min(1).max(200).optional(),
  /** How long backups are kept, for the policy: set what the backups really do. */
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(14),
});

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  isProduction: boolean;
  logLevel: z.infer<typeof envSchema>['LOG_LEVEL'];
  apiPort: number;
  webOrigin: string;
  databaseUrl: string;
  databasePoolMax: number;
  redisUrl: string;
  sessionTtlMs: number;
  trustProxy: boolean;
  workerQueues: readonly QueueName[];
  workerConcurrency: number;
  encryptionKey: Buffer;
  artifacts:
    | { driver: 'file'; dir: string }
    | { driver: 's3'; bucket: string; region: string | null; endpoint: string | null };
  crawlerUserAgent: string;
  crawlTime: { baseMs: number; perPageMs: number; linksMs: number };
  crawlerHostOverrides: Readonly<Record<string, { host: string; port: number }>>;
  publicUrl: string;
  shopifyApp: { clientId: string; clientSecret: string } | null;
  outboundAddresses: readonly string[];
  shopifyInsecureHttp: boolean;
  browser: LaunchOptions;
  browserPageIntervalMs: number;
  browserCartIntervalMs: number;
  browserBlockCooldownsMs: readonly number[];
  mail: {
    from: string;
    /** Where emails are written without a mail server. */
    dir: string;
    smtp: {
      host: string;
      port: number;
      /** Encrypted from the first byte, instead of after STARTTLS. */
      encrypted: boolean;
      login: { user: string; password: string } | null;
    } | null;
  };
  pagespeedApiKey: string | null;
  localLighthouse: boolean;
  /** How often a page is measured at most, and until when one is measured again. */
  performanceRuns: { max: number; timeLimitMs: number };
  figma: { apiUrl: string; maxBodyBytes: number; maxSelectedFrames: number };
  designScreenshotMaxBytes: number;
  securityScripts: { limit: number; maxBytes: number };
  securityThirdParty: { blocklistUrl: string | null; blocklistMaxBytes: number; sizeLimit: number };
  securityLogin: { pageLimit: number };
  ai: {
    /** Null: AI is off and every AI feature skips itself (P12-04). */
    apiKey: string | null;
    baseUrl: string;
    /** The model of each task. */
    models: Readonly<Record<AiTask, string>>;
    maxInputTokens: number;
    timeoutMs: number;
    maxRetries: number;
    extraBody: Readonly<Record<string, unknown>>;
    /** US dollars per million tokens, by model. */
    prices: Readonly<Record<string, AiPrice>>;
    auditBudgetMicroUsd: number;
    orgMonthlyBudgetMicroUsd: number;
    maxOutputTokens: number;
    cacheDays: number;
    privateDataAllowed: boolean;
    concurrency: number;
    contentMaxRequests: number;
    contentMaxMs: number;
    outageFailures: number;
    outagePauseMs: number;
    visualMaxCaptures: number;
    uxMaxScreens: number;
  };
  /** Plans by id, and the one workspaces are on by default (D-073). */
  plans: Readonly<Record<string, Plan>>;
  defaultPlan: string;
  billing: {
    trialDays: number;
    stripe: {
      secretKey: string;
      webhookSecret: string;
      apiUrl: string;
      tax: boolean;
      /** Price ids by plan and interval: the first is offered, the rest are still recognized. */
      prices: Readonly<Record<string, Partial<Record<BillingInterval, string[]>>>>;
    };
  } | null;
  retention: { graceMs: number; evidenceMs: number; pageCopiesMs: number; cron: string };
  supportEmail: string | null;
  /** Null: no privacy policy is published. */
  company: {
    name: string;
    address: string;
    hosting: { name: string; location: string };
    backupDays: number;
  } | null;
  deployment: { name: string; release: string | null };
  sentry: { endpoint: string; publicKey: string } | null;
  alertIntervalMs: number;
  alerts: { queueWaitMs: number; diskFreePercent: number };
  backupDir: string | null;
}

export interface AiPrice {
  input: number;
  cachedInput: number;
  output: number;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

function parseWorkerQueues(raw: string): QueueName[] {
  if (raw.trim() === '*') {
    return [...ALL_QUEUES];
  }
  const names = raw
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = names.filter((name) => !isQueueName(name));
  if (unknown.length > 0) {
    throw new Error(`WORKER_QUEUES contains unknown queues: ${unknown.join(', ')}`);
  }
  return names as QueueName[];
}

function parseHostOverrides(raw: string, isProduction: boolean): AppConfig['crawlerHostOverrides'] {
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length > 0 && isProduction) {
    throw new Error(
      'CRAWLER_HOST_OVERRIDES is a development aid and must not be set in production',
    );
  }
  const overrides: Record<string, { host: string; port: number }> = {};
  for (const entry of entries) {
    const match = /^([a-z0-9.-]+)=([^:]+):(\d+)$/i.exec(entry);
    if (!match?.[1] || !match[2] || !match[3]) {
      throw new Error(`CRAWLER_HOST_OVERRIDES entry "${entry}" must look like host=ip:port`);
    }
    overrides[match[1].toLowerCase()] = { host: match[2], port: Number(match[3]) };
  }
  return overrides;
}

/** Parses and validates process environment once at startup; fails fast with a readable message. */
export function loadAppConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  // A line left empty in .env means "not set".
  const settings = Object.entries(source).filter(([, value]) => value !== '');
  const result = envSchema.safeParse(Object.fromEntries(settings));
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  const env = result.data;
  const plans = parsePlans(env.PLANS, env.DEFAULT_PLAN);
  return {
    env: env.NODE_ENV,
    isProduction: env.NODE_ENV === 'production',
    logLevel: env.LOG_LEVEL,
    apiPort: env.API_PORT,
    webOrigin: env.WEB_ORIGIN.replace(/\/$/, ''),
    databaseUrl: env.DATABASE_URL,
    databasePoolMax: env.DATABASE_POOL_MAX,
    redisUrl: env.REDIS_URL,
    sessionTtlMs: env.SESSION_TTL_DAYS * DAY_MS,
    trustProxy: env.TRUST_PROXY,
    workerQueues: parseWorkerQueues(env.WORKER_QUEUES),
    workerConcurrency: env.WORKER_CONCURRENCY,
    encryptionKey: Buffer.from(env.ENCRYPTION_KEY, 'base64'),
    artifacts: parseArtifacts(env),
    crawlerUserAgent: env.CRAWLER_USER_AGENT,
    crawlTime: {
      baseMs: Math.round(env.CRAWL_BASE_MINUTES * 60_000),
      perPageMs: Math.round(env.CRAWL_SECONDS_PER_PAGE * 1000),
      linksMs: Math.round(env.LINK_CHECK_MAX_MINUTES * 60_000),
    },
    crawlerHostOverrides: parseHostOverrides(
      env.CRAWLER_HOST_OVERRIDES,
      env.NODE_ENV === 'production',
    ),
    publicUrl: (env.PUBLIC_URL ?? env.WEB_ORIGIN).replace(/\/$/, ''),
    shopifyApp: parseShopifyApp(env.SHOPIFY_CLIENT_ID, env.SHOPIFY_CLIENT_SECRET),
    outboundAddresses: parseAddresses(env.OUTBOUND_ADDRESSES),
    shopifyInsecureHttp: parseInsecureHttp(
      env.SHOPIFY_INSECURE_HTTP,
      env.NODE_ENV === 'production',
    ),
    browser: { executablePath: env.BROWSER_EXECUTABLE_PATH, sandbox: env.BROWSER_SANDBOX },
    browserPageIntervalMs: env.BROWSER_PAGE_INTERVAL_MS,
    browserCartIntervalMs: env.BROWSER_CART_INTERVAL_MS,
    browserBlockCooldownsMs: env.BROWSER_BLOCK_COOLDOWNS_S.map((seconds) => seconds * 1000),
    mail: { from: env.MAIL_FROM, dir: env.MAIL_DIR, smtp: parseSmtp(env) },
    pagespeedApiKey: env.PAGESPEED_API_KEY ?? null,
    localLighthouse: env.LOCAL_LIGHTHOUSE,
    performanceRuns: {
      max: env.PERFORMANCE_RUNS,
      timeLimitMs: Math.round(env.PERFORMANCE_MAX_MINUTES * 60_000),
    },
    figma: {
      apiUrl: parseApiUrl('FIGMA_API_URL', env.FIGMA_API_URL, env.NODE_ENV === 'production'),
      maxBodyBytes: env.FIGMA_MAX_FILE_MB * 1024 * 1024,
      maxSelectedFrames: env.FIGMA_MAX_SELECTED_FRAMES,
    },
    designScreenshotMaxBytes: env.DESIGN_SCREENSHOT_MAX_MB * 1024 * 1024,
    securityScripts: {
      limit: env.SECURITY_SCRIPT_LIMIT,
      maxBytes: env.SECURITY_SCRIPT_MAX_MB * 1024 * 1024,
    },
    securityThirdParty: {
      blocklistUrl: env.SECURITY_DOMAIN_BLOCKLIST_URL ?? null,
      blocklistMaxBytes: env.SECURITY_DOMAIN_BLOCKLIST_MAX_MB * 1024 * 1024,
      sizeLimit: env.SECURITY_THIRD_PARTY_SIZE_LIMIT,
    },
    securityLogin: { pageLimit: env.SECURITY_LOGIN_PAGE_LIMIT },
    ai: {
      apiKey: env.AI_API_KEY ?? null,
      baseUrl: parseApiUrl('AI_BASE_URL', env.AI_BASE_URL, env.NODE_ENV === 'production'),
      models: parseTaskModels(env.AI_TASK_MODELS, env.AI_MODEL),
      maxInputTokens: env.AI_MAX_INPUT_TOKENS,
      timeoutMs: env.AI_TIMEOUT_SECONDS * 1000,
      maxRetries: env.AI_MAX_RETRIES,
      extraBody: parseExtraBody(env.AI_EXTRA_BODY),
      prices: parsePrices(env.AI_PRICES, [
        env.AI_MODEL,
        ...Object.values(parseTaskModels(env.AI_TASK_MODELS, env.AI_MODEL)),
      ]),
      auditBudgetMicroUsd: Math.round(env.AI_AUDIT_BUDGET_USD * 1_000_000),
      orgMonthlyBudgetMicroUsd: Math.round(env.AI_ORG_MONTHLY_BUDGET_USD * 1_000_000),
      maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
      cacheDays: env.AI_CACHE_DAYS,
      privateDataAllowed: env.AI_PRIVATE_DATA_ALLOWED,
      concurrency: env.AI_CONCURRENCY,
      contentMaxRequests: env.AI_CONTENT_MAX_REQUESTS,
      contentMaxMs: Math.round(env.AI_CONTENT_MAX_MINUTES * 60_000),
      outageFailures: env.AI_OUTAGE_FAILURES,
      outagePauseMs: env.AI_OUTAGE_PAUSE_SECONDS * 1000,
      visualMaxCaptures: env.AI_VISUAL_MAX_CAPTURES,
      uxMaxScreens: env.AI_UX_MAX_SCREENS,
    },
    ...plans,
    billing: parseBilling(env, plans),
    retention: {
      graceMs: env.ERASURE_GRACE_DAYS * DAY_MS,
      evidenceMs: env.EVIDENCE_RETENTION_DAYS * DAY_MS,
      pageCopiesMs: env.PAGE_COPY_RETENTION_DAYS * DAY_MS,
      cron: env.MAINTENANCE_CRON,
    },
    supportEmail: env.SUPPORT_EMAIL ?? null,
    company: parseCompany(env),
    deployment: { name: env.DEPLOYMENT_NAME ?? env.NODE_ENV, release: env.RELEASE ?? null },
    sentry: env.SENTRY_DSN ? parseSentryDsn(env.SENTRY_DSN) : null,
    alertIntervalMs: env.ALERT_INTERVAL_MINUTES * 60_000,
    alerts: {
      queueWaitMs: env.ALERT_QUEUE_WAIT_MINUTES * 60_000,
      diskFreePercent: env.ALERT_DISK_FREE_PERCENT,
    },
    backupDir: env.BACKUP_DIR ?? null,
  };
}

/** The workspace's Figma token travels with every request: never in clear in production. */
/** An API base without its trailing slash; API keys travel to it, so HTTPS in production. */
/** `https://<public key>@<host>[/path]/<project id>` → where reports are posted, and with which key. */
function parseSentryDsn(raw: string): AppConfig['sentry'] {
  const { protocol, host, username, pathname } = new URL(raw);
  const [, path = '', project = ''] = /^(.*)\/([^/]+)$/.exec(pathname) ?? [];
  if (!username || !project) {
    throw new Error('SENTRY_DSN must look like https://<key>@<host>/<project id>');
  }
  return {
    endpoint: `${protocol}//${host}${path}/api/${project}/envelope/`,
    publicKey: username,
  };
}

function parseSmtp({ SMTP_URL, NODE_ENV }: z.infer<typeof envSchema>): AppConfig['mail']['smtp'] {
  if (!SMTP_URL) {
    if (NODE_ENV === 'production') {
      throw new Error('SMTP_URL is missing: invitations and password links could not be sent');
    }
    return null;
  }
  const { protocol, hostname, port, username, password } = new URL(SMTP_URL);
  const encrypted = protocol === 'smtps:';
  return {
    host: hostname,
    port: port ? Number(port) : encrypted ? 465 : 587,
    encrypted,
    login: username
      ? { user: decodeURIComponent(username), password: decodeURIComponent(password) }
      : null,
  };
}

function parseCompany(env: z.infer<typeof envSchema>): AppConfig['company'] {
  const { COMPANY_NAME, COMPANY_ADDRESS, HOSTING_PROVIDER, HOSTING_LOCATION, SUPPORT_EMAIL } = env;
  if (!COMPANY_NAME) {
    return null;
  }
  if (!COMPANY_ADDRESS || !HOSTING_PROVIDER || !HOSTING_LOCATION || !SUPPORT_EMAIL) {
    throw new Error(
      'COMPANY_NAME publishes the privacy policy, which also needs COMPANY_ADDRESS, HOSTING_PROVIDER, HOSTING_LOCATION and SUPPORT_EMAIL',
    );
  }
  return {
    name: COMPANY_NAME,
    address: COMPANY_ADDRESS,
    hosting: { name: HOSTING_PROVIDER, location: HOSTING_LOCATION },
    backupDays: env.BACKUP_RETENTION_DAYS,
  };
}

function parseArtifacts(env: z.infer<typeof envSchema>): AppConfig['artifacts'] {
  if (env.ARTIFACTS_DRIVER === 'file') {
    return { driver: 'file', dir: env.ARTIFACTS_DIR };
  }
  if (!env.S3_BUCKET) {
    throw new Error('ARTIFACTS_DRIVER=s3 needs S3_BUCKET');
  }
  return {
    driver: 's3',
    bucket: env.S3_BUCKET,
    region: env.S3_REGION ?? null,
    endpoint: env.S3_ENDPOINT
      ? parseApiUrl('S3_ENDPOINT', env.S3_ENDPOINT, env.NODE_ENV === 'production')
      : null,
  };
}

function parseApiUrl(name: string, raw: string, isProduction: boolean): string {
  if (isProduction && new URL(raw).protocol !== 'https:') {
    throw new Error(`${name} must use HTTPS in production`);
  }
  return raw.replace(/\/+$/, '');
}

/** `TASK=model,…` over the default model for every task. */
function parseTaskModels(raw: string, defaultModel: string): Record<AiTask, string> {
  const models = Object.fromEntries(AI_TASKS.map((task) => [task, defaultModel])) as Record<
    AiTask,
    string
  >;
  for (const entry of raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)) {
    const [task, model] = entry.split('=').map((part) => part.trim());
    if (!task || !model || !isAiTask(task)) {
      throw new Error(
        `AI_TASK_MODELS entry "${entry}" must look like TASK=model, with TASK one of ${AI_TASKS.join(', ')}`,
      );
    }
    models[task] = model;
  }
  return models;
}

const PRICE = /^([^=\s]+)=(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/;

/** `model=input/cachedInput/output,…`; every model in use must have a price, or budgets can't hold. */
function parsePrices(raw: string, modelsInUse: readonly string[]): Record<string, AiPrice> {
  const prices: Record<string, AiPrice> = {};
  for (const entry of raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)) {
    const match = PRICE.exec(entry.replace(/\s+/g, ''));
    if (!match?.[1]) {
      throw new Error(`AI_PRICES entry "${entry}" must look like model=input/cachedInput/output`);
    }
    prices[match[1]] = {
      input: Number(match[2]),
      cachedInput: Number(match[3]),
      output: Number(match[4]),
    };
  }
  const unpriced = [...new Set(modelsInUse)].filter((model) => prices[model] === undefined);
  if (unpriced.length > 0) {
    throw new Error(`AI_PRICES has no price for ${unpriced.join(', ')}`);
  }
  return prices;
}

function parseExtraBody(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('AI_EXTRA_BODY must be a JSON object');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('AI_EXTRA_BODY must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function parsePlans(raw: string, defaultPlan: string): Pick<AppConfig, 'plans' | 'defaultPlan'> {
  let given: unknown;
  try {
    given = JSON.parse(raw);
  } catch {
    given = null;
  }
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    throw new Error('PLANS must be a JSON object of plan id → limits');
  }
  const plans: Record<string, Plan> = { ...DEFAULT_PLANS };
  for (const [id, limits] of Object.entries(given)) {
    const name = planIdSchema.safeParse(id);
    if (!name.success) {
      throw new Error(`PLANS: "${id}" is no plan id (${name.error.issues[0]?.message})`);
    }
    const plan = planSchema.safeParse({ ...plans[id], ...limits });
    if (!plan.success) {
      const problems = plan.error.issues.map(
        (issue) => `${issue.path.join('.') || 'plan'}: ${issue.message}`,
      );
      throw new Error(`PLANS.${id} is invalid: ${problems.join('; ')}`);
    }
    plans[id] = plan.data;
  }
  if (!plans[defaultPlan]) {
    throw new Error(`DEFAULT_PLAN "${defaultPlan}" isn't one of ${Object.keys(plans).join(', ')}`);
  }
  return { plans, defaultPlan };
}

const priceIds = z
  .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
  .transform((ids) => (typeof ids === 'string' ? [ids] : ids));
const stripePricesSchema = z.record(
  planIdSchema,
  z
    .strictObject({ month: priceIds.optional(), year: priceIds.optional() })
    .refine(({ month, year }) => month ?? year, 'needs a month or year price'),
);

function parseBilling(
  env: z.infer<typeof envSchema>,
  { plans, defaultPlan }: Pick<AppConfig, 'plans' | 'defaultPlan'>,
): AppConfig['billing'] {
  const { STRIPE_SECRET_KEY: secretKey, STRIPE_WEBHOOK_SECRET: webhookSecret } = env;
  if (!secretKey && !webhookSecret) {
    return null;
  }
  if (!secretKey || !webhookSecret) {
    throw new Error('Set both STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, or neither');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(env.STRIPE_PRICES);
  } catch {
    throw new Error('STRIPE_PRICES must be a JSON object of plan id → prices');
  }
  const parsed = stripePricesSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`STRIPE_PRICES is invalid: ${z.prettifyError(parsed.error)}`);
  }
  const prices = parsed.data;
  const unknown = Object.keys(prices).filter((id) => !plans[id]);
  if (Object.keys(prices).length === 0 || unknown.length > 0) {
    throw new Error(
      unknown.length > 0
        ? `STRIPE_PRICES names plans that aren’t configured: ${unknown.join(', ')}`
        : 'STRIPE_PRICES names no plan to sell',
    );
  }
  const all = Object.values(prices).flatMap(({ month = [], year = [] }) => [...month, ...year]);
  if (new Set(all).size < all.length) {
    throw new Error('STRIPE_PRICES gives one price to two plans or intervals');
  }
  if (plans[defaultPlan]?.auditsPerStore === null) {
    // It is what a workspace falls back to when its subscription ends.
    throw new Error(
      `With plans for sale, DEFAULT_PLAN can’t be ${defaultPlan}, which has no limits: use FREE`,
    );
  }
  return {
    trialDays: env.BILLING_TRIAL_DAYS,
    stripe: {
      secretKey,
      webhookSecret,
      apiUrl: parseApiUrl('STRIPE_API_URL', env.STRIPE_API_URL, env.NODE_ENV === 'production'),
      tax: env.STRIPE_TAX,
      prices,
    },
  };
}

function parseShopifyApp(clientId?: string, clientSecret?: string): AppConfig['shopifyApp'] {
  if ((clientId === undefined) !== (clientSecret === undefined)) {
    throw new Error('Set both SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET, or neither');
  }
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** A typo here would send people to allow the wrong address, so it stops startup instead. */
function parseAddresses(raw: string): string[] {
  const addresses = raw
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean);
  for (const address of addresses) {
    const [ip = '', prefix] = address.split('/');
    const bits = isIP(ip) === 6 ? 128 : 32;
    if (isIP(ip) === 0 || (prefix !== undefined && !(/^\d+$/.test(prefix) && +prefix <= bits))) {
      throw new Error(`OUTBOUND_ADDRESSES: "${address}" is no IP address or CIDR range`);
    }
  }
  return addresses;
}

function parseInsecureHttp(enabled: boolean, isProduction: boolean): boolean {
  if (enabled && isProduction) {
    throw new Error('SHOPIFY_INSECURE_HTTP is a development aid and must not be set in production');
  }
  return enabled;
}
