import { describe, expect, it } from 'vitest';
import type { CrawlAuditInput } from '../src/index.js';
import { runRules, SECURITY_RULES, securityFacts } from '../src/index.js';
import { corsMisconfiguration } from '../src/rules/security/cors-rules.js';
import { loginFrameProtection } from '../src/rules/security/login-rules.js';
import { input, loginPage, loginScan, ORIGIN, page, run } from './builders.js';

describe('login pages can be framed (P11-05)', () => {
  it('waits for a scan level that reads login pages, without vouching for earlier findings', () => {
    const { execution } = run(loginFrameProtection, input());
    expect(execution.status).toBe('NOT_APPLICABLE');
    const result = runRules([loginFrameProtection], input());
    expect(result.executions[0]?.partial).toBe(true);
  });

  it('flags a login form other sites can frame, with the headers as evidence', () => {
    const data = input({
      login: loginScan([
        loginPage('/login', { headers: { 'x-frame-options': 'ALLOW-FROM https://x.example' } }),
        loginPage('/account/login'),
      ]),
    });
    const { execution, findings } = run(loginFrameProtection, data);
    expect(execution).toMatchObject({ applicable: 2, failed: 1 });
    expect(findings).toEqual([
      expect.objectContaining({
        entityKey: `${ORIGIN}/login`,
        severity: 'MEDIUM',
        findingType: 'WARNING',
        detail: expect.stringContaining('ALLOW-FROM'),
        evidence: [
          { kind: 'url', label: 'Login page', url: `${ORIGIN}/login` },
          {
            kind: 'code',
            label: 'Response headers',
            code: 'x-frame-options: ALLOW-FROM https://x.example\ncontent-security-policy: (not sent)',
          },
        ],
      }),
    ]);
    expect(runRules([loginFrameProtection], data).executions[0]?.partial).toBe(false);
  });

  it('judges a login page once, however many addresses lead to it', () => {
    const data = input({
      login: loginScan([
        loginPage('/account/login', { headers: {} }),
        loginPage('/account', { finalUrl: `${ORIGIN}/account/login`, headers: {} }),
      ]),
    });
    expect(run(loginFrameProtection, data).findings).toHaveLength(1);
  });

  it('judges only login forms the site serves itself', () => {
    const unprotected = { headers: {} };
    const data = input({
      login: loginScan([
        loginPage('/help', { ...unprotected, passwordField: false }),
        loginPage('/sso', { ...unprotected, offSite: 'identity.example' }),
        loginPage('/gone', { ...unprotected, status: 404 }),
      ]),
    });
    expect(run(loginFrameProtection, data).findings).toEqual([]);
  });

  it('leaves earlier findings open when some candidates went unread', () => {
    const data = input({
      login: loginScan([loginPage('/login')], [`${ORIGIN}/login`, `${ORIGIN}/signin`]),
    });
    const result = runRules([loginFrameProtection], data);
    expect(result.executions[0]).toMatchObject({ partial: true });
  });
});

describe('CORS headers (P11-05)', () => {
  const withCors = (
    pages: { path: string; origin: string; credentials?: boolean }[],
    extra: Partial<CrawlAuditInput> = {},
  ) =>
    input({
      pages: [
        page('/', { pageType: 'HOME' }),
        ...pages.map(({ path, origin, credentials }) =>
          page(
            path,
            {},
            {
              headers: {
                'access-control-allow-origin': origin,
                ...(credentials ? { 'access-control-allow-credentials': 'true' } : {}),
              },
            },
          ),
        ),
      ],
      ...extra,
    });

  it.each([
    ['*', false],
    [ORIGIN, true],
    ['http://www.demo-store.com', true],
    ['https://partner.example', true],
  ])('accepts %s (credentials: %s)', (origin, credentials) => {
    const { execution, findings } = run(
      corsMisconfiguration,
      withCors([{ path: '/a', origin, credentials }]),
    );
    expect(findings).toEqual([]);
    expect(execution).toMatchObject({ status: 'EXECUTED', applicable: 1 });
  });

  it.each([
    ['null', true, 'CORS trusts the "null" origin', 'HIGH', 'DEFECT'],
    ['null', false, 'CORS trusts the "null" origin', 'MEDIUM', 'WARNING'],
    [
      'http://partner.example',
      true,
      'CORS trusts an origin served over plain HTTP',
      'HIGH',
      'WARNING',
    ],
    [
      'http://partner.example',
      false,
      'CORS trusts an origin served over plain HTTP',
      'LOW',
      'WARNING',
    ],
    ['http://localhost:3000', false, 'CORS trusts a development address', 'LOW', 'WARNING'],
    ['https://192.168.1.20', true, 'CORS trusts a development address', 'MEDIUM', 'WARNING'],
    ['*', true, 'CORS header that browsers refuse', 'LOW', 'RECOMMENDATION'],
    [
      'https://a.example, https://b.example',
      false,
      'CORS header that browsers refuse',
      'LOW',
      'RECOMMENDATION',
    ],
  ] as const)('flags %s (credentials: %s)', (origin, credentials, title, severity, findingType) => {
    const { findings } = run(corsMisconfiguration, withCors([{ path: '/a', origin, credentials }]));
    expect(findings).toEqual([expect.objectContaining({ title, severity, findingType })]);
  });

  it('reports each kind once with every response, at its worst severity', () => {
    const { findings } = run(
      corsMisconfiguration,
      withCors([
        { path: '/a', origin: 'null' },
        { path: '/b', origin: 'null', credentials: true },
      ]),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ entityKey: 'cors:null_origin', severity: 'HIGH' });
    expect(findings[0]?.evidence[1]).toEqual({
      kind: 'list',
      label: 'Responses',
      items: [`${ORIGIN}/a`, `${ORIGIN}/b`],
    });
  });

  it('reads the login pages’ responses too, and calls platform-managed gaps information', () => {
    const login = loginScan([
      loginPage('/login', { headers: { 'access-control-allow-origin': 'null' } }),
    ]);
    expect(run(corsMisconfiguration, input({ login })).findings).toHaveLength(1);
    const hosted = withCors([{ path: '/a', origin: 'null' }], { platformHosted: 'SHOPIFY' });
    expect(run(corsMisconfiguration, hosted).findings[0]).toMatchObject({
      severity: 'INFO',
      findingType: 'INFO',
    });
  });

  it('is not applicable without any response to read', () => {
    expect(run(corsMisconfiguration, input({ pages: [] })).execution.status).toBe('NOT_APPLICABLE');
  });
});

describe('security facts for login, CORS and rate limits (P11-05)', () => {
  it('summarizes what the audit saw', () => {
    const data = input({
      pages: [
        page(
          '/',
          { pageType: 'HOME' },
          { headers: { 'access-control-allow-origin': '*', 'x-ratelimit-limit': '60' } },
        ),
      ],
      login: loginScan(
        [
          loginPage('/login', { headers: {} }),
          loginPage('/sso', { offSite: 'identity.example', passwordField: false }),
        ],
        [`${ORIGIN}/login`, `${ORIGIN}/sso`, `${ORIGIN}/signin`],
      ),
    });
    const facts = securityFacts(data, runRules(SECURITY_RULES, data), 'STANDARD');
    expect(facts.login).toEqual({
      candidates: 3,
      pages: [{ url: `${ORIGIN}/login`, framable: true }],
      offSite: ['identity.example'],
    });
    expect(facts.cors).toEqual({ responses: 1, origins: ['*'], credentials: false });
    expect(facts.rateLimits).toEqual({
      refused: 0,
      announced: [{ name: 'x-ratelimit-limit', value: '60', url: `${ORIGIN}/` }],
    });
  });

  it('has no login facts when login pages weren’t read', () => {
    const facts = securityFacts(input(), runRules(SECURITY_RULES, input()), 'PASSIVE');
    expect(facts.login).toBeNull();
    expect(facts.cors).toEqual({ responses: 0, origins: [], credentials: false });
  });
});
