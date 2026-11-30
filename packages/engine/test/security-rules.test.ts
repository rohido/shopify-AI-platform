import { describe, expect, it } from 'vitest';
import type { CrawlAuditInput } from '../src/index.js';
import { runRules, SECURITY_RULES } from '../src/index.js';
import * as content from '../src/rules/security/content-rules.js';
import * as transport from '../src/rules/security/transport-rules.js';
import { input, ORIGIN, page, run } from './builders.js';

const https = (
  overrides: Partial<NonNullable<NonNullable<CrawlAuditInput['transport']>['https']>> = {},
) => ({
  reachable: true,
  authorized: true,
  authorizationError: null,
  protocol: 'TLSv1.3',
  validTo: '2027-06-01T00:00:00.000Z',
  issuer: "Let's Encrypt",
  ...overrides,
});

const withHeaders = (headers: Record<string, string>, extra: Partial<CrawlAuditInput> = {}) =>
  input({ pages: [page('/', { pageType: 'HOME' }, { headers })], ...extra });

describe('Security rule pack', () => {
  it('raises nothing on a well-configured store (negative case for every rule)', () => {
    const result = runRules(SECURITY_RULES, input());
    expect(result.findings).toEqual([]);
    expect(result.executions.filter((e) => e.status === 'ERRORED')).toEqual([]);
  });
});

describe('transport & TLS', () => {
  it('flags unreachable HTTPS and skips when probes did not run', () => {
    const down = input({ transport: { https: https({ reachable: false }), httpRedirect: null } });
    expect(run(transport.httpsUnavailable, down).findings).toHaveLength(1);
    expect(run(transport.httpsUnavailable, input({ transport: null })).execution.status).toBe(
      'NOT_APPLICABLE',
    );
  });

  it.each([
    [{ status: 200, location: null, error: null }, 'HIGH', 'DEFECT'],
    [{ status: 301, location: 'http://demo-store.com/', error: null }, 'HIGH', 'DEFECT'],
    [{ status: 302, location: `${ORIGIN}/`, error: null }, 'LOW', 'RECOMMENDATION'],
    [{ status: null, location: null, error: 'ECONNREFUSED' }, 'INFO', 'INFO'],
  ] as const)('judges the HTTP→HTTPS redirect %o', (httpRedirect, severity, findingType) => {
    const data = input({ transport: { https: https(), httpRedirect } });
    expect(run(transport.httpNotRedirected, data).findings[0]).toMatchObject({
      severity,
      findingType,
    });
  });

  it('accepts a permanent redirect to HTTPS', () => {
    const data = input({
      transport: {
        https: https(),
        httpRedirect: { status: 308, location: `${ORIGIN}/`, error: null },
      },
    });
    expect(run(transport.httpNotRedirected, data).findings).toEqual([]);
  });

  it('flags an invalid certificate as critical', () => {
    const data = input({
      transport: {
        https: https({ authorized: false, authorizationError: 'CERT_HAS_EXPIRED' }),
        httpRedirect: null,
      },
    });
    expect(run(transport.certificateInvalid, data).findings[0]).toMatchObject({
      severity: 'CRITICAL',
      detail: 'CERT_HAS_EXPIRED',
    });
  });

  it('warns before expiry using a tunable window', () => {
    const soon = input({
      transport: { https: https({ validTo: '2026-12-05T00:00:00.000Z' }), httpRedirect: null },
    });
    expect(run(transport.certificateExpiring, soon).findings[0]?.title).toBe(
      'TLS certificate expires in 5 day(s)',
    );
    expect(run(transport.certificateExpiring, soon, { days: 3 }).findings).toEqual([]);
    const invalid = input({
      transport: { https: https({ authorized: false }), httpRedirect: null },
    });
    expect(run(transport.certificateExpiring, invalid).execution.status).toBe('NOT_APPLICABLE');
  });
});

describe('security headers', () => {
  it('flags missing or short HSTS', () => {
    expect(run(transport.hstsHeader, withHeaders({})).findings[0]).toMatchObject({
      severity: 'MEDIUM',
      detail: 'Header not sent',
    });
    const short = run(
      transport.hstsHeader,
      withHeaders({ 'strict-transport-security': 'max-age=86400' }),
    );
    expect(short.findings[0]?.detail).toBe('max-age is 1 days (recommended ≥ 180)');
    expect(
      run(transport.hstsHeader, withHeaders({ 'strict-transport-security': 'max-age=86400' }), {
        minMaxAge: 3600,
      }).findings,
    ).toEqual([]);
  });

  it('downgrades platform-managed header gaps to INFO on Shopify', () => {
    const { findings, execution } = run(
      transport.hstsHeader,
      withHeaders({}, { platformHosted: 'SHOPIFY' }),
    );
    expect(findings[0]).toMatchObject({
      severity: 'INFO',
      findingType: 'INFO',
      title: 'HSTS is missing or too short (platform-managed)',
    });
    expect(execution.failed).toBe(0);
  });

  it('skips HSTS on plain-HTTP sites', () => {
    const pages = [page('http://demo-store.com/', { pageType: 'HOME' }, { headers: {} })];
    expect(run(transport.hstsHeader, input({ pages })).execution.status).toBe('NOT_APPLICABLE');
  });

  it('checks CSP, nosniff, referrer and permissions policies', () => {
    expect(run(transport.cspHeader, withHeaders({})).findings).toHaveLength(1);
    expect(
      run(transport.contentTypeOptionsHeader, withHeaders({ 'x-content-type-options': 'sniff' }))
        .findings[0]?.detail,
    ).toBe('Unexpected value "sniff"');
    expect(
      run(transport.referrerPolicyHeader, withHeaders({ 'referrer-policy': 'unsafe-url' }))
        .findings,
    ).toHaveLength(1);
    expect(
      run(transport.referrerPolicyHeader, withHeaders({ 'referrer-policy': 'no-referrer' }))
        .findings,
    ).toEqual([]);
    expect(run(transport.permissionsPolicyHeader, withHeaders({})).findings).toHaveLength(1);
  });

  it('accepts either X-Frame-Options or CSP frame-ancestors as frame protection', () => {
    expect(
      run(
        transport.frameProtectionHeader,
        withHeaders({ 'content-security-policy': "frame-ancestors 'none'" }),
      ).findings,
    ).toEqual([]);
    expect(
      run(
        transport.frameProtectionHeader,
        withHeaders({ 'x-frame-options': 'ALLOW-FROM https://x' }),
      ).findings,
    ).toHaveLength(1);
  });
});

describe('cookies', () => {
  const withCookies = (cookies: string[], extra: Partial<CrawlAuditInput> = {}) =>
    input({ pages: [page('/', { pageType: 'HOME' }, { cookies })], ...extra });

  it('parses attributes without values', () => {
    expect(
      content.parseSetCookie(
        'sid=[redacted]; Path=/; Secure; HttpOnly; SameSite=Strict',
        `${ORIGIN}/`,
      ),
    ).toMatchObject({
      name: 'sid',
      secure: true,
      httpOnly: true,
      sameSite: 'strict',
    });
  });

  it('flags session cookies without Secure/HttpOnly as a warning, others as recommendations', () => {
    const { findings, execution } = run(
      content.cookieFlags,
      withCookies([
        'sessionid=[redacted]; Path=/',
        'theme=[redacted]; Path=/; Secure',
        'ok=[redacted]; Secure; SameSite=Lax',
      ]),
    );
    expect(findings.map((f) => [f.entityKey, f.severity])).toEqual([
      ['cookie:sessionid', 'MEDIUM'],
      ['cookie:theme', 'LOW'],
    ]);
    expect(execution.applicable).toBe(3);
  });

  it('reports Shopify-set cookies as platform-managed INFO', () => {
    const { findings } = run(
      content.cookieFlags,
      withCookies(['_shopify_y=[redacted]; Path=/'], { platformHosted: 'SHOPIFY' }),
    );
    expect(findings[0]).toMatchObject({ severity: 'INFO', findingType: 'INFO' });
  });
});

describe('mixed content & third parties', () => {
  const resources = [
    { url: 'http://demo-store.com/theme.js', type: 'SCRIPT' as const, thirdParty: false },
    { url: 'http://cdn.example/widget.js', type: 'SCRIPT' as const, thirdParty: true },
    { url: 'http://demo-store.com/hero.jpg', type: 'IMAGE' as const, thirdParty: false },
    { url: 'https://cdn.shopify.com/s/files/app.js', type: 'SCRIPT' as const, thirdParty: true },
  ];

  it('flags active mixed content, leaving third-party scripts to their own rule', () => {
    const { findings } = run(
      content.mixedActiveContent,
      input({ pages: [page('/a', { resources })] }),
    );
    expect(findings[0]?.evidence[1]).toMatchObject({
      items: ['SCRIPT: http://demo-store.com/theme.js'],
    });
  });

  it('flags insecure images as passive mixed content', () => {
    expect(
      run(content.mixedPassiveContent, input({ pages: [page('/a', { resources })] })).findings,
    ).toHaveLength(1);
  });

  it('inventories script domains as INFO without affecting the score', () => {
    const { findings, execution } = run(
      content.thirdPartyInventory,
      input({ pages: [page('/a', { resources }), page('/b', { resources })] }),
    );
    expect(findings[0]?.evidence[0]).toMatchObject({
      kind: 'table',
      rows: [
        ['cdn.example', 'Third party', 'script', '1', '2'],
        ['cdn.shopify.com', 'Platform', 'script', '1', '2'],
      ],
    });
    expect(execution.failed).toBe(0);
  });

  it('reports each insecure third-party script once with the pages loading it', () => {
    const { findings } = run(
      content.insecureThirdPartyScript,
      input({ pages: [page('/a', { resources }), page('/b', { resources })] }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ entityKey: 'script:http://cdn.example/widget.js' });
    expect(findings[0]?.evidence[1]).toMatchObject({ items: [`${ORIGIN}/a`, `${ORIGIN}/b`] });
  });
});

describe('exposed secrets', () => {
  it('groups matches by secret and keeps the match severity', () => {
    const match = {
      type: 'shopify_admin_token',
      label: 'Shopify Admin API access token',
      severity: 'CRITICAL' as const,
      findingType: 'DEFECT' as const,
      redacted: 'shpat_…9f',
      hash: 'abc123',
    };
    const data = input({
      secrets: [
        { ...match, pageUrl: `${ORIGIN}/` },
        { ...match, pageUrl: `${ORIGIN}/products/tee` },
        {
          type: 'google_api_key',
          label: 'Google API key',
          severity: 'INFO',
          findingType: 'INFO',
          redacted: 'AIzaSy…Q0',
          hash: 'def456',
          pageUrl: `${ORIGIN}/`,
        },
      ],
    });
    const { findings, execution } = run(content.secretPattern, data);
    expect(findings.map((f) => [f.entityKey, f.severity])).toEqual([
      ['secret:abc123', 'CRITICAL'],
      ['secret:def456', 'INFO'],
    ]);
    expect(findings[0]?.evidence[2]).toMatchObject({
      items: [`${ORIGIN}/`, `${ORIGIN}/products/tee`],
    });
    expect(execution.failed).toBe(1);
    expect(JSON.stringify(findings)).not.toMatch(/shpat_[0-9a-f]{32}/);
  });

  it('is applicable whenever pages were scanned', () => {
    expect(run(content.secretPattern, input()).execution).toMatchObject({
      status: 'EXECUTED',
      failed: 0,
    });
  });
});
