import { describe, expect, it } from 'vitest';
import type { CrawlAuditInput } from '../src/index.js';
import { runRules, SECURITY_RULES } from '../src/index.js';
import * as content from '../src/rules/security/content-rules.js';
import * as thirdParty from '../src/rules/security/third-party-rules.js';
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
      title: 'HSTS is missing or too short (managed by Shopify)',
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
        ['cdn.example', 'Unknown vendor', 'script', '1', '2', '—'],
        ['cdn.shopify.com', 'Shopify (platform)', 'script', '1', '2', '—'],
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
  const match = {
    type: 'shopify_admin_token',
    label: 'Shopify Admin API access token',
    severity: 'CRITICAL' as const,
    findingType: 'DEFECT' as const,
    confidence: 0.95,
    basis: 'Shopify token format',
    redacted: 'shpat_…',
    hash: 'abc123',
  };
  const at = (via: 'PAGE' | 'SCRIPT' | 'SOURCE_MAP', path: string, file: string | null = null) => ({
    via,
    url: `${ORIGIN}${path}`,
    file,
  });

  it('groups sightings in page source by secret, and keeps their severity', () => {
    const data = input({
      secrets: [
        { ...match, location: at('PAGE', '/') },
        { ...match, location: at('PAGE', '/products/tee') },
        // Seen only in a script: the scripts rule's business.
        { ...match, hash: 'fff999', location: at('SCRIPT', '/assets/app.js') },
        {
          type: 'google_api_key',
          label: 'Google API key',
          severity: 'INFO',
          findingType: 'INFO',
          confidence: 0.9,
          basis: 'public by design',
          redacted: 'AIza…',
          hash: 'def456',
          location: at('PAGE', '/'),
        },
      ],
    });
    const { findings, execution } = run(content.secretPattern, data);
    expect(findings.map((f) => [f.entityKey, f.severity, f.title])).toEqual([
      ['secret:abc123', 'CRITICAL', 'Shopify Admin API access token exposed in page source'],
      ['secret:def456', 'INFO', 'Google API key exposed in page source'],
    ]);
    expect(findings[0]?.evidence[2]).toMatchObject({ value: 'Shopify token format' });
    expect(findings[0]?.evidence[3]).toMatchObject({
      items: [`${ORIGIN}/`, `${ORIGIN}/products/tee`],
    });
    expect(execution).toMatchObject({ failed: 1, partial: false });
    expect(JSON.stringify(findings)).not.toMatch(/shpat_[0-9a-f]{32}/);
  });

  it('reports a secret in the site’s scripts once, with each script and source map', () => {
    const scripts = {
      scanned: [{ url: `${ORIGIN}/assets/app.js`, bytes: 10, sourceMap: null }],
      skipped: [],
    };
    const data = input({
      scripts,
      secrets: [
        { ...match, confidence: 0.6, location: at('SCRIPT', '/assets/app.js') },
        { ...match, location: at('SOURCE_MAP', '/assets/app.js.map', 'src/api.ts') },
      ],
    });
    const { findings, execution } = run(content.secretInCode, data);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      title: 'Shopify Admin API access token exposed in a source map',
      confidence: 0.95,
      pageUrl: null,
    });
    expect(findings[0]?.evidence[3]).toMatchObject({
      items: [`${ORIGIN}/assets/app.js`, `${ORIGIN}/assets/app.js.map (src/api.ts)`],
    });
    expect(execution).toMatchObject({ status: 'EXECUTED', partial: false });
    // Scripts left unread can't vouch that a secret in them is gone.
    expect(
      run(
        content.secretInCode,
        input({ scripts: { ...scripts, skipped: [{ url: 'x', reason: 'HTTP 500' }] } }),
      ).execution.partial,
    ).toBe(true);
    expect(run(content.secretInCode, input()).execution).toMatchObject({
      status: 'NOT_APPLICABLE',
      partial: true,
    });
  });

  it('is applicable whenever pages were scanned', () => {
    expect(run(content.secretPattern, input()).execution).toMatchObject({
      status: 'EXECUTED',
      failed: 0,
    });
  });
});

describe('public source maps', () => {
  const scanned = (
    url: string,
    sourceMap: { url: string | null; files: number; withContent: number } | null,
  ) => ({
    url,
    bytes: 1_000,
    sourceMap,
  });

  it('recommends taking down published source maps, one finding per script across deploys', () => {
    const data = input({
      scripts: {
        scanned: [
          scanned(`${ORIGIN}/assets/app.js?v=17`, {
            url: `${ORIGIN}/assets/app.js.map`,
            files: 12,
            withContent: 12,
          }),
          scanned(`${ORIGIN}/assets/inline.js`, { url: null, files: 2, withContent: 0 }),
          scanned(`${ORIGIN}/assets/plain.js`, null),
        ],
        skipped: [],
      },
    });
    const { findings, execution } = run(content.sourceMapPublic, data);
    expect(findings.map((finding) => [finding.entityKey, finding.title])).toEqual([
      [`source-map:${ORIGIN}/assets/app.js`, 'Source map published for app.js'],
      [`source-map:${ORIGIN}/assets/inline.js`, 'Source map published for inline.js'],
    ]);
    expect(findings[0]?.evidence[2]).toMatchObject({ value: '12 listed, 12 with their full code' });
    expect(findings[1]?.evidence[1]).toMatchObject({ value: 'Inlined in the script' });
    // Every scanned script is checked, so a map taken down verifies its issue as fixed.
    expect(execution).toMatchObject({ status: 'EXECUTED' });
  });

  it('isn’t applicable below the STANDARD scan level, where no script is read', () => {
    expect(run(content.sourceMapPublic, input()).execution).toMatchObject({
      status: 'NOT_APPLICABLE',
      partial: true,
    });
    expect(run(content.sourceMapPublic, input({ scripts: null })).execution.status).toBe(
      'NOT_APPLICABLE',
    );
  });
});

describe('sensitive files', () => {
  const env = {
    path: '/.env',
    label: 'Environment file',
    severity: 'CRITICAL' as const,
    findingType: 'DEFECT' as const,
    reveals: ['DATABASE_URL=…'],
    credentials: ['Stripe live secret key: sk_live_…'],
  };

  it('reports each readable sensitive file with what it gives away', () => {
    const data = input({
      files: { probed: ['/.env', '/.git/config'], exposed: [env], unreachable: [] },
    });
    const { findings, execution } = run(content.sensitiveFile, data);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      entityKey: 'file:/.env',
      title: 'Environment file publicly readable at /.env',
      severity: 'CRITICAL',
    });
    expect(findings[0]?.evidence[0]).toMatchObject({ url: `${ORIGIN}/.env` });
    expect(findings[0]?.evidence[2]).toMatchObject({
      items: ['Stripe live secret key: sk_live_…'],
    });
    expect(execution).toMatchObject({ status: 'EXECUTED', partial: false });
  });

  it('vouches for nothing when the paths weren’t probed or didn’t answer', () => {
    expect(run(content.sensitiveFile, input()).execution).toMatchObject({
      status: 'NOT_APPLICABLE',
      partial: true,
    });
    expect(
      run(
        content.sensitiveFile,
        input({ files: { probed: ['/.env'], exposed: [], unreachable: ['/.env'] } }),
      ).execution.partial,
    ).toBe(true);
  });
});

describe('third-party risk', () => {
  const script = (url: string) => ({ url, type: 'SCRIPT' as const, thirdParty: true });
  const loaded = (...urls: string[]) =>
    input({ pages: [page('/', { resources: urls.map(script) })] });
  const withContext = (
    data: CrawlAuditInput,
    context: Partial<NonNullable<CrawlAuditInput['thirdParty']>>,
  ): CrawlAuditInput => ({
    ...data,
    thirdParty: {
      known: null,
      blocklist: null,
      blocklistMissing: false,
      scriptBytes: {},
      ...context,
    },
  });

  it('flags hijacked and suspicious script domains, never the platform', () => {
    const data = loaded(
      'https://cdn.polyfill.io/v3/polyfill.min.js',
      'https://stripe-js.com/v3.js',
      'https://cdn.shopify.com/s/files/app.js',
      'https://static.klaviyo.com/onsite.js',
    );
    const { findings, execution } = run(thirdParty.suspiciousThirdParty, data);
    expect(findings.map((f) => [f.entityKey, f.severity, f.findingType])).toEqual([
      ['domain:cdn.polyfill.io', 'CRITICAL', 'DEFECT'],
      ['domain:stripe-js.com', 'HIGH', 'WARNING'],
    ]);
    expect(execution).toMatchObject({ applicable: 3, partial: false });
    // A blocklist that didn't load can't vouch for anything.
    expect(
      run(thirdParty.suspiciousThirdParty, withContext(data, { blocklistMissing: true })).execution
        .partial,
    ).toBe(true);
  });

  it('warns about domains no earlier audit saw, once there is a baseline', () => {
    const data = loaded(
      'https://static.klaviyo.com/onsite.js',
      'https://widgets.example.org/w.js',
      'https://cdn.judge.me/widget.js',
    );
    expect(run(thirdParty.newThirdParty, data).execution).toMatchObject({
      status: 'NOT_APPLICABLE',
      partial: true,
    });
    const { findings } = run(
      thirdParty.newThirdParty,
      withContext(data, { known: { 'static.klaviyo.com': '2026-12-01T00:00:00.000Z' } }),
    );
    expect(findings.map((f) => [f.entityKey, f.severity])).toEqual([
      ['new-domain:cdn.judge.me', 'LOW'],
      ['new-domain:widgets.example.org', 'HIGH'],
    ]);
  });

  it('recommends trimming third parties past the project’s limits', () => {
    const data = withContext(loaded('https://a.example.org/a.js', 'https://b.example.net/b.js'), {
      scriptBytes: {
        'https://a.example.org/a.js': 300 * 1024,
        'https://b.example.net/b.js': 50 * 1024,
      },
    });
    expect(run(thirdParty.thirdPartyWeight, data).findings).toEqual([]);
    const strict = run(thirdParty.thirdPartyWeight, data, { maxDomains: 1, maxScriptKb: 100 });
    expect(strict.findings[0]).toMatchObject({
      entityKey: 'site',
      title: '2 third-party domains, 350 KB of their scripts',
    });
    expect(strict.findings[0]?.evidence[1]).toMatchObject({
      rows: [
        ['a.example.org', 'Unknown vendor', '1', '300 KB'],
        ['b.example.net', 'Unknown vendor', '1', '50 KB'],
      ],
    });
  });

  it('lists when each domain was first seen in the inventory', () => {
    const data = withContext(
      loaded('https://static.klaviyo.com/onsite.js', 'https://widgets.example.org/w.js'),
      { known: { 'static.klaviyo.com': '2026-12-01T09:00:00.000Z' } },
    );
    const table = run(content.thirdPartyInventory, data).findings[0]?.evidence[0];
    expect(table).toMatchObject({
      rows: [
        ['static.klaviyo.com', 'Klaviyo (marketing)', 'script', '1', '1', '2026-12-01'],
        ['widgets.example.org', 'Unknown vendor', 'script', '1', '1', 'this audit'],
      ],
    });
  });
});
