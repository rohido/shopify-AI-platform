import { describe, expect, it } from 'vitest';
import {
  detectPlatformHosting,
  runRules,
  SECURITY_RULES,
  securityFacts,
  seoFacts,
} from '../src/index.js';
import { input, ORIGIN, page } from './builders.js';

describe('detectPlatformHosting', () => {
  it('recognizes Shopify-hosted storefronts by header or theme markers', () => {
    expect(
      detectPlatformHosting([page('/', { pageType: 'HOME' }, { headers: { 'x-shopid': '1' } })]),
    ).toBe('SHOPIFY');
    expect(
      detectPlatformHosting([
        page('/', { pageType: 'HOME' }, { headers: { 'powered-by': 'Shopify' } }),
      ]),
    ).toBe('SHOPIFY');
    expect(
      detectPlatformHosting([
        page(
          '/',
          { pageType: 'HOME' },
          { shopify: { detected: true, pageType: 'index', themeName: 'Dawn' } },
        ),
      ]),
    ).toBe('SHOPIFY');
  });

  it('treats other hosting (including headless) as merchant-managed', () => {
    expect(
      detectPlatformHosting([page('/', { pageType: 'HOME' }, { headers: { server: 'nginx' } })]),
    ).toBeNull();
    expect(detectPlatformHosting([])).toBeNull();
  });
});

describe('module facts', () => {
  it('summarizes the crawl for the SEO dashboard', () => {
    const data = input({
      pages: [
        page('/', { pageType: 'HOME' }),
        page('/hidden', {}, { metaRobots: 'noindex' }),
        page('/cart', {
          status: null,
          error: 'ROBOTS_DISALLOWED: Blocked',
          parsed: false,
          meta: null,
        }),
      ],
    });
    expect(seoFacts(data, 12)).toEqual({
      kind: 'SEO',
      crawledUrls: 2,
      htmlPages: 2,
      indexablePages: 1,
      sitemapUrls: 12,
      robotsFound: true,
      crawlComplete: true,
    });
  });

  it('marks host-managed gaps and checks that did not apply', () => {
    const shopify = input({
      platformHosted: 'SHOPIFY',
      pages: [page('http://demo-store.com/', { pageType: 'HOME' }, { headers: {} })],
    });
    const facts = securityFacts(shopify, runRules(SECURITY_RULES, shopify), 'PASSIVE');
    const state = (name: string) => facts.headers.find((h) => h.name === name)?.state;
    expect(state('strict-transport-security')).toBe('NOT_APPLICABLE');
    expect(state('content-security-policy')).toBe('PLATFORM');
  });

  it('builds the header matrix, cookie table and third-party list for the Security dashboard', () => {
    const data = input({
      pages: [
        page(
          '/',
          {
            pageType: 'HOME',
            resources: [{ url: 'https://cdn.example/w.js', type: 'SCRIPT', thirdParty: true }],
          },
          {
            headers: { 'x-content-type-options': 'nosniff' },
            cookies: ['cart=[redacted]; Secure; SameSite=Lax'],
          },
        ),
      ],
    });
    const facts = securityFacts(data, runRules(SECURITY_RULES, data), 'STANDARD');
    // The level the audit ran at travels with its facts (D-057).
    expect(facts.scanLevel).toBe('STANDARD');
    expect(facts.checkedUrl).toBe(`${ORIGIN}/`);
    expect(facts.headers.find((h) => h.name === 'x-content-type-options')).toEqual({
      name: 'x-content-type-options',
      value: 'nosniff',
      state: 'OK',
    });
    expect(facts.headers.find((h) => h.name === 'strict-transport-security')).toMatchObject({
      value: null,
      state: 'FAILING',
    });
    expect(facts.cookies).toEqual([
      { name: 'cart', secure: true, httpOnly: false, sameSite: 'lax' },
    ]);
    expect(facts.thirdParties).toEqual([
      {
        host: 'cdn.example',
        owner: 'THIRD_PARTY',
        types: ['script'],
        urls: 1,
        pages: 1,
        category: 'UNKNOWN',
        vendor: null,
        // No inventory context (an input without it): no first-seen date, nothing "new".
        firstSeen: null,
        isNew: false,
        suspicious: [],
        bytes: null,
      },
    ]);
    expect(JSON.stringify(facts)).not.toContain('[redacted]');
  });
});
