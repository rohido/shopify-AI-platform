import { describe, expect, it } from 'vitest';
import { hasRole } from './enums.js';
import { MODULE_JOBS, MODULE_QUEUES, QUEUES } from './queues.js';
import {
  auditConfigurationSchema,
  connectShopifyTokenSchema,
  createProjectSchema,
  createTestRunSchema,
  DEFAULT_AUDIT_CONFIGURATION,
  partialAuditConfigurationSchema,
  registerSchema,
  resolveAuditConfiguration,
  shopDomainSchema,
  startShopifyOAuthSchema,
} from './schemas.js';
import { scanLevelAllows } from './security-scan.js';

describe('registerSchema', () => {
  it('normalizes email and trims name', () => {
    const parsed = registerSchema.parse({
      name: '  Aditya ',
      email: ' Aditya@Example.COM ',
      password: 'correct horse battery',
    });
    expect(parsed).toEqual({
      name: 'Aditya',
      email: 'aditya@example.com',
      password: 'correct horse battery',
    });
  });

  it('rejects short passwords', () => {
    const result = registerSchema.safeParse({ name: 'A', email: 'a@b.co', password: 'short' });
    expect(result.success).toBe(false);
  });
});

describe('createProjectSchema', () => {
  it('normalizes the website URL and applies defaults', () => {
    const parsed = createProjectSchema.parse({
      name: 'Store',
      websiteUrl: 'www.Store.com/pages/x',
    });
    expect(parsed.websiteUrl).toBe('https://www.store.com');
    expect(parsed.platform).toBe('SHOPIFY');
    expect(parsed.environment).toBe('PRODUCTION');
    expect(parsed.configuration).toEqual({});
  });

  it('reports a field error for internal hosts', () => {
    const result = createProjectSchema.safeParse({ name: 'X', websiteUrl: 'http://localhost' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['websiteUrl']);
  });
});

describe('createTestRunSchema', () => {
  it('de-duplicates modules', () => {
    const parsed = createTestRunSchema.parse({ modules: ['SEO', 'SEO', 'UI'] });
    expect(parsed.modules).toEqual(['SEO', 'UI']);
  });

  it('requires at least one module', () => {
    expect(createTestRunSchema.safeParse({ modules: [] }).success).toBe(false);
  });

  it('starts without consent to active security tests, and with no scan level of its own', () => {
    const parsed = createTestRunSchema.parse({ modules: ['SECURITY'] });
    expect(parsed.activeScanConsent).toBe(false);
    expect(parsed.configuration.securityScanLevel).toBeUndefined();
    expect(
      createTestRunSchema.safeParse({
        modules: ['SECURITY'],
        configuration: { securityScanLevel: 'INTRUSIVE' },
      }).success,
    ).toBe(false);
  });
});

describe('security scan levels', () => {
  it('run passive by default, and each level allows the ones below it', () => {
    expect(resolveAuditConfiguration().securityScanLevel).toBe('PASSIVE');
    expect(scanLevelAllows('AUTHORIZED_ACTIVE', 'STANDARD')).toBe(true);
    expect(scanLevelAllows('STANDARD', 'STANDARD')).toBe(true);
    expect(scanLevelAllows('STANDARD', 'AUTHORIZED_ACTIVE')).toBe(false);
    expect(scanLevelAllows('PASSIVE', 'STANDARD')).toBe(false);
  });
});

describe('resolveAuditConfiguration', () => {
  it('applies layers in order and ignores undefined values', () => {
    const config = resolveAuditConfiguration(
      { maxPages: 50 },
      { maxDepth: 2, maxPages: undefined },
    );
    expect(config).toEqual({ ...DEFAULT_AUDIT_CONFIGURATION, maxPages: 50, maxDepth: 2 });
  });

  it('keeps every setting a later layer does not mention', () => {
    expect(partialAuditConfigurationSchema.parse({})).toEqual({});
    expect(partialAuditConfigurationSchema.parse({ maxPages: 10 })).toEqual({ maxPages: 10 });
    const project = {
      enableAiAnalysis: false,
      samplesPerPageType: 5,
      rules: { 'ui.visual.changed': { enabled: false } },
    };
    const run = partialAuditConfigurationSchema.parse({ maxPages: 10 });
    expect(resolveAuditConfiguration(project, run)).toEqual({
      ...DEFAULT_AUDIT_CONFIGURATION,
      ...project,
      maxPages: 10,
    });
  });

  it('reads a run stored before a setting existed with that setting’s default', () => {
    const { enableAiUxReview: _, rules: __, ...stored } = DEFAULT_AUDIT_CONFIGURATION;
    expect(auditConfigurationSchema.parse(stored)).toEqual(DEFAULT_AUDIT_CONFIGURATION);
  });
});

describe('roles and queues', () => {
  it('ranks roles', () => {
    expect(hasRole('OWNER', 'ADMIN')).toBe(true);
    expect(hasRole('MEMBER', 'ADMIN')).toBe(false);
    expect(hasRole('VIEWER', 'VIEWER')).toBe(true);
  });

  it('fans CONTENT out into its sub-module queues', () => {
    expect(MODULE_JOBS.CONTENT.map((job) => job.queue)).toContain(QUEUES.inventoryAudit);
    expect(MODULE_QUEUES).not.toContain(QUEUES.orchestrator);
    expect(new Set(MODULE_QUEUES).size).toBe(MODULE_QUEUES.length);
  });
});

describe('store connection inputs', () => {
  it('normalizes shop domains from handles and pasted URLs', () => {
    expect(shopDomainSchema.parse('Demo-Store')).toBe('demo-store.myshopify.com');
    expect(shopDomainSchema.parse(' https://demo-store.myshopify.com/admin/products?x=1 ')).toBe(
      'demo-store.myshopify.com',
    );
    expect(shopDomainSchema.safeParse('demo.store.com').success).toBe(false);
    expect(shopDomainSchema.safeParse('demo store').success).toBe(false);
  });

  it('requires both app credentials or neither for OAuth', () => {
    expect(startShopifyOAuthSchema.safeParse({ shopDomain: 'demo' }).success).toBe(true);
    expect(
      startShopifyOAuthSchema.safeParse({ shopDomain: 'demo', clientId: 'client-id-1' }).success,
    ).toBe(false);
  });

  it('accepts only Admin API token shapes', () => {
    expect(
      connectShopifyTokenSchema.safeParse({
        shopDomain: 'demo',
        accessToken: `shpat_${'a'.repeat(32)}`,
      }).success,
    ).toBe(true);
    expect(
      connectShopifyTokenSchema.safeParse({ shopDomain: 'demo', accessToken: 'password123' })
        .success,
    ).toBe(false);
  });
});
