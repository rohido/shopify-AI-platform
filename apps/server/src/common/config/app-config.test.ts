import { AI_TASKS, ALL_QUEUES, DEFAULT_PLANS } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { loadAppConfig } from './app-config.js';

const base = {
  API_PORT: '4100',
  WEB_ORIGIN: 'http://web.test:3200/',
  DATABASE_URL: 'postgresql://qa:qa@localhost:5433/qa',
  REDIS_URL: 'redis://localhost:6380/0',
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  MAIL_FROM: 'QA <no-reply@example.com>',
};

const production = { ...base, NODE_ENV: 'production', SMTP_URL: 'smtps://smtp.example.com' };

const without = (name: keyof typeof base) =>
  Object.fromEntries(Object.entries(base).filter(([key]) => key !== name));

describe('loadAppConfig', () => {
  it('reads addresses from the environment and defaults only the tunables', () => {
    const config = loadAppConfig(base);
    expect(config).toMatchObject({
      env: 'development',
      apiPort: 4100,
      webOrigin: 'http://web.test:3200',
      publicUrl: 'http://web.test:3200',
      workerConcurrency: 4,
      isProduction: false,
    });
    expect(config.mail.from).toBe('QA <no-reply@example.com>');
    expect(config.workerQueues).toEqual(ALL_QUEUES);
    expect(config.sessionTtlMs).toBe(14 * 24 * 60 * 60 * 1000);
  });

  it('has no defaults for the port, the web origin or the sender address', () => {
    for (const name of ['API_PORT', 'WEB_ORIGIN', 'MAIL_FROM'] as const) {
      expect(() => loadAppConfig(without(name))).toThrow(new RegExp(name));
    }
  });

  it('takes a setting left empty for one that isn’t there', () => {
    const empty = { SUPPORT_EMAIL: '', RELEASE: '', OUTBOUND_ADDRESSES: '', BACKUP_DIR: '' };
    expect(loadAppConfig({ ...base, ...empty })).toEqual(loadAppConfig(base));
    expect(() => loadAppConfig({ ...base, WEB_ORIGIN: '' })).toThrow(/WEB_ORIGIN/);
  });

  it('parses an explicit queue list', () => {
    const config = loadAppConfig({ ...base, WORKER_QUEUES: 'orchestrator, seo-audit' });
    expect(config.workerQueues).toEqual(['orchestrator', 'seo-audit']);
  });

  it('fails fast on unknown queues and missing variables', () => {
    expect(() => loadAppConfig({ ...base, WORKER_QUEUES: 'seo-audit,nope' })).toThrow(/nope/);
    expect(() => loadAppConfig({ REDIS_URL: base.REDIS_URL })).toThrow(/DATABASE_URL/);
    expect(() => loadAppConfig({ ...base, ENCRYPTION_KEY: 'too-short' })).toThrow(/ENCRYPTION_KEY/);
  });

  it('accepts crawler host overrides in development only', () => {
    const overrides = 'demo-store.com=127.0.0.1:4500';
    expect(
      loadAppConfig({ ...base, CRAWLER_HOST_OVERRIDES: overrides }).crawlerHostOverrides,
    ).toEqual({
      'demo-store.com': { host: '127.0.0.1', port: 4500 },
    });
    expect(() =>
      loadAppConfig({ ...base, NODE_ENV: 'production', CRAWLER_HOST_OVERRIDES: overrides }),
    ).toThrow(/must not be set in production/);
    expect(() => loadAppConfig({ ...base, CRAWLER_HOST_OVERRIDES: 'nonsense' })).toThrow(
      /host=ip:port/,
    );
  });

  it('runs without AI unless a key is set, every task on the default model', () => {
    const { ai } = loadAppConfig(base);
    expect(ai).toMatchObject({
      apiKey: null,
      maxInputTokens: 32_000,
      timeoutMs: 60_000,
      maxRetries: 2,
      extraBody: { enable_thinking: false },
    });
    expect(new Set(Object.values(ai.models))).toEqual(new Set(['qwen3.7-flash']));
    expect(Object.keys(ai.models)).toEqual([...AI_TASKS]);
  });

  it('gives tasks their own models and checks what the AI settings say', () => {
    const { ai } = loadAppConfig({
      ...base,
      AI_API_KEY: 'sk-config-test',
      AI_BASE_URL: 'https://ai.example.com/v1/',
      AI_TASK_MODELS: 'VISUAL_DIFF=qwen3.8-flash, UX_REVIEW = qwen3.8-flash',
      AI_EXTRA_BODY: '{}',
    });
    expect(ai).toMatchObject({
      apiKey: 'sk-config-test',
      baseUrl: 'https://ai.example.com/v1',
      extraBody: {},
    });
    expect(ai.models).toMatchObject({
      VISUAL_DIFF: 'qwen3.8-flash',
      UX_REVIEW: 'qwen3.8-flash',
      CONTENT_QUALITY: 'qwen3.7-flash',
    });
    expect(() => loadAppConfig({ ...base, AI_TASK_MODELS: 'SUMMARY=qwen3.8-flash' })).toThrow(
      /TASK=model/,
    );
    expect(() => loadAppConfig({ ...base, AI_EXTRA_BODY: '[1]' })).toThrow(/JSON object/);
    expect(() => loadAppConfig({ ...base, AI_EXTRA_BODY: '{nope' })).toThrow(/JSON object/);
    expect(() => loadAppConfig({ ...production, AI_BASE_URL: 'http://ai.example.com/v1' })).toThrow(
      /AI_BASE_URL must use HTTPS/,
    );
  });

  it('keeps deleted things for two weeks by default and never past Shopify’s thirty days', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(loadAppConfig(base).retention).toEqual({
      graceMs: 14 * day,
      evidenceMs: 180 * day,
      pageCopiesMs: 14 * day,
      cron: '30 2 * * *',
    });
    expect(loadAppConfig({ ...base, ERASURE_GRACE_DAYS: '30' }).retention.graceMs).toBe(30 * day);
    expect(() => loadAppConfig({ ...base, ERASURE_GRACE_DAYS: '31' })).toThrow(
      /ERASURE_GRACE_DAYS/,
    );
    expect(() => loadAppConfig({ ...base, MAINTENANCE_CRON: 'nightly' })).toThrow(/cron pattern/);
  });

  it('keeps files in a directory, or in a bucket it was given', () => {
    expect(loadAppConfig(base).artifacts).toEqual({ driver: 'file', dir: '.data/artifacts' });
    const s3 = (env: Record<string, string>) =>
      loadAppConfig({ ...base, ARTIFACTS_DRIVER: 's3', ...env }).artifacts;
    expect(s3({ S3_BUCKET: 'qa-files' })).toEqual({
      driver: 's3',
      bucket: 'qa-files',
      region: null,
      endpoint: null,
    });
    expect(
      s3({ S3_BUCKET: 'qa-files', S3_REGION: 'auto', S3_ENDPOINT: 'http://storage.local:9000/' }),
    ).toMatchObject({ region: 'auto', endpoint: 'http://storage.local:9000' });
    expect(() => s3({})).toThrow(/needs S3_BUCKET/);
    expect(() =>
      s3({ S3_BUCKET: 'qa-files', S3_ENDPOINT: 'http://storage.local', NODE_ENV: 'production' }),
    ).toThrow(/S3_ENDPOINT must use HTTPS/);
  });

  it('takes the addresses it reaches Shopify from, and refuses a typo', () => {
    expect(loadAppConfig(base).outboundAddresses).toEqual([]);
    const addresses = (value: string) => loadAppConfig({ ...base, OUTBOUND_ADDRESSES: value });
    expect(addresses('203.0.113.7, 198.51.100.0/24,2001:db8::/64').outboundAddresses).toEqual([
      '203.0.113.7',
      '198.51.100.0/24',
      '2001:db8::/64',
    ]);
    for (const typo of ['203.0.113', '203.0.113.7/33', '203.0.113.7/x', 'example.com']) {
      expect(() => addresses(typo)).toThrow(/no IP address or CIDR range/);
    }
  });

  it('lays configured plans over the built-in ones, and runs workspaces without limits by default', () => {
    expect(loadAppConfig(base)).toMatchObject({ plans: DEFAULT_PLANS, defaultPlan: 'INTERNAL' });
    const extra = { ...DEFAULT_PLANS.AGENCY, name: 'Agency 50', stores: 50 };
    const config = loadAppConfig({
      ...base,
      DEFAULT_PLAN: 'FREE',
      PLANS: JSON.stringify({ FREE: { pagesPerAudit: 100 }, AGENCY_50: extra }),
    });
    expect(config.defaultPlan).toBe('FREE');
    expect(config.plans).toEqual({
      ...DEFAULT_PLANS,
      FREE: { ...DEFAULT_PLANS.FREE, pagesPerAudit: 100 },
      AGENCY_50: extra,
    });
  });

  it('refuses plans it can’t read, with the reason', () => {
    const plans =
      (PLANS: string, DEFAULT_PLAN = 'INTERNAL') =>
      () =>
        loadAppConfig({ ...base, PLANS, DEFAULT_PLAN });
    expect(plans('free: 1')).toThrow(/PLANS must be a JSON object/);
    expect(plans('[]')).toThrow(/PLANS must be a JSON object/);
    expect(plans('{"FREE":{"storess":2}}')).toThrow(/PLANS.FREE is invalid: .*storess/);
    expect(plans('{"NEW":{"name":"New"}}')).toThrow(/PLANS.NEW is invalid: .*stores/);
    expect(plans('{"pro plan":{}}')).toThrow(/"pro plan" is no plan id/);
    expect(plans('{}', 'GOLD')).toThrow(/DEFAULT_PLAN "GOLD" isn't one of INTERNAL, FREE/);
  });

  it('sends emails through a mail server, which production can’t do without', () => {
    const smtp = (SMTP_URL: string) => loadAppConfig({ ...base, SMTP_URL }).mail.smtp;
    expect(loadAppConfig(base).mail.smtp).toBeNull();
    expect(smtp('smtps://me%40shop.example:p%2Fss@smtp.example.com')).toEqual({
      host: 'smtp.example.com',
      port: 465,
      encrypted: true,
      login: { user: 'me@shop.example', password: 'p/ss' },
    });
    expect(smtp('smtp://smtp.example.com')).toMatchObject({
      port: 587,
      encrypted: false,
      login: null,
    });
    expect(smtp('smtp://mail:2525')).toMatchObject({ host: 'mail', port: 2525 });
    expect(() => smtp('https://smtp.example.com')).toThrow(/SMTP_URL/);
    expect(() => loadAppConfig({ ...base, NODE_ENV: 'production' })).toThrow(/SMTP_URL is missing/);
  });

  it('publishes a privacy policy only when it knows everything the policy says', () => {
    expect(loadAppConfig(base).company).toBeNull();
    const company = {
      COMPANY_NAME: 'Example Ltd',
      COMPANY_ADDRESS: '1 Example Road, Pune, India',
      HOSTING_PROVIDER: 'Example Hosting',
      HOSTING_LOCATION: 'India',
      SUPPORT_EMAIL: 'help@example.com',
    };
    expect(loadAppConfig({ ...base, ...company, BACKUP_RETENTION_DAYS: '7' }).company).toEqual({
      name: 'Example Ltd',
      address: '1 Example Road, Pune, India',
      hosting: { name: 'Example Hosting', location: 'India' },
      backupDays: 7,
    });
    for (const name of Object.keys(company).slice(1)) {
      const { [name as keyof typeof company]: _, ...rest } = company;
      expect(() => loadAppConfig({ ...base, ...rest }), name).toThrow(/also needs/);
    }
  });

  it('sells plans when it has Stripe’s keys, the first price of each being the one on offer', () => {
    expect(loadAppConfig(base).billing).toBeNull();
    const keys = { STRIPE_SECRET_KEY: 'sk_test_key', STRIPE_WEBHOOK_SECRET: 'whsec_test' };
    const selling = { ...base, ...keys, DEFAULT_PLAN: 'FREE' };
    const prices = (STRIPE_PRICES: unknown, extra = {}) =>
      loadAppConfig({ ...selling, STRIPE_PRICES: JSON.stringify(STRIPE_PRICES), ...extra }).billing;
    expect(
      prices({ STARTER: { month: 'price_1' }, PRO: { month: ['price_3', 'price_2'] } }),
    ).toEqual({
      trialDays: 0,
      stripe: {
        secretKey: 'sk_test_key',
        webhookSecret: 'whsec_test',
        apiUrl: 'https://api.stripe.com',
        tax: false,
        prices: { STARTER: { month: ['price_1'] }, PRO: { month: ['price_3', 'price_2'] } },
      },
    });
    const pro = { PRO: { month: 'price_1' } };
    expect(prices(pro, { BILLING_TRIAL_DAYS: '14', STRIPE_TAX: 'true' })).toMatchObject({
      trialDays: 14,
      stripe: { tax: true },
    });

    expect(() => loadAppConfig({ ...base, STRIPE_SECRET_KEY: 'sk_test_key' })).toThrow(/Set both/);
    expect(() => loadAppConfig({ ...selling, STRIPE_PRICES: 'PRO' })).toThrow(/JSON object/);
    expect(() => prices({})).toThrow(/names no plan to sell/);
    expect(() => prices({ PRO: {} })).toThrow(/needs a month or year price/);
    expect(() => prices({ PRO: { week: 'price_1' } })).toThrow(/STRIPE_PRICES is invalid/);
    expect(() => prices({ GOLD: { month: 'price_1' } })).toThrow(/aren’t configured: GOLD/);
    expect(() => prices({ ...pro, STARTER: { year: 'price_1' } })).toThrow(
      /one price to two plans/,
    );
    // A workspace whose subscription ends must not fall back to a plan without limits.
    expect(() => prices(pro, { DEFAULT_PLAN: 'INTERNAL' })).toThrow(/use FREE/);
    // Keys never travel unencrypted in production.
    const plain = { STRIPE_API_URL: 'http://stripe.test' };
    expect(prices(pro, plain)?.stripe.apiUrl).toBe('http://stripe.test');
    expect(() => prices(pro, { ...production, ...plain })).toThrow(/STRIPE_API_URL/);
  });

  it('prices every model in use and turns budgets into micro-dollars', () => {
    const { ai } = loadAppConfig({
      ...base,
      AI_AUDIT_BUDGET_USD: '0.25',
      AI_ORG_MONTHLY_BUDGET_USD: '12.5',
    });
    expect(ai.prices['qwen3.7-flash']).toEqual({ input: 0.03, cachedInput: 0.006, output: 0.13 });
    expect(ai).toMatchObject({
      auditBudgetMicroUsd: 250_000,
      orgMonthlyBudgetMicroUsd: 12_500_000,
      maxOutputTokens: 4096,
      cacheDays: 90,
      privateDataAllowed: false,
    });
    expect(() => loadAppConfig({ ...base, AI_TASK_MODELS: 'VISUAL_DIFF=qwen-vl-max' })).toThrow(
      /no price for qwen-vl-max/,
    );
    expect(() => loadAppConfig({ ...base, AI_PRICES: 'qwen3.7-flash=0.03' })).toThrow(
      /model=input\/cachedInput\/output/,
    );
  });
});
