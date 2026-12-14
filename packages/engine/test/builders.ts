import type { PageSnapshotMetadata } from '@qa/core';
import type { AuditPage, CrawlAuditInput, LoginPage, LoginScan, Rule } from '../src/index.js';
import { runRules } from '../src/index.js';

export const ORIGIN = 'https://demo-store.com';

/** Metadata of a healthy page: every SEO/Security rule passes unless a test changes something. */
export function meta(overrides: Partial<PageSnapshotMetadata> = {}): PageSnapshotMetadata {
  return {
    redirects: [],
    redirectError: null,
    timing: { ttfbMs: 50, totalMs: 120 },
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
      'content-security-policy': "default-src 'self'; frame-ancestors 'self'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'camera=(), microphone=()',
      'x-frame-options': 'SAMEORIGIN',
    },
    cookies: [],
    title: 'Organic Cotton T-Shirt — Demo Store Basics',
    titleCount: 1,
    metaDescription:
      'Soft organic cotton t-shirt in six colours. Free shipping over $50 and 30-day returns on every order.',
    metaDescriptionCount: 1,
    metaRobots: null,
    canonicals: [],
    hreflang: [],
    htmlLang: 'en',
    viewport: 'width=device-width, initial-scale=1',
    headings: [
      { level: 1, text: 'Organic Cotton T-Shirt' },
      { level: 2, text: 'Details' },
    ],
    wordCount: 400,
    openGraph: {
      'og:title': 'Organic Cotton T-Shirt',
      'og:description': 'Soft tee',
      'og:image': `${ORIGIN}/tee.jpg`,
    },
    jsonLd: [],
    classificationSource: 'URL',
    shopify: null,
    bodyTruncated: false,
    ...overrides,
  };
}

let counter = 0;

/** A healthy, uniquely titled product page at `path`; canonical is self unless overridden. */
export function page(
  path: string,
  overrides: Partial<AuditPage> = {},
  metaOverrides: Partial<PageSnapshotMetadata> = {},
): AuditPage {
  counter += 1;
  const url = new URL(path, ORIGIN).href;
  return {
    url,
    finalUrl: url,
    pageType: 'PRODUCT',
    status: 200,
    depth: 1,
    inSitemap: false,
    contentType: 'text/html; charset=utf-8',
    error: null,
    parsed: true,
    meta: meta({
      title: `Organic Cotton T-Shirt number ${counter} — Demo Store`,
      metaDescription: `Soft organic cotton t-shirt number ${counter} in six colours. Free shipping over $50 and 30-day returns.`,
      canonicals: [url],
      ...metaOverrides,
    }),
    links: [],
    images: [],
    resources: [],
    ...overrides,
  };
}

export function input(overrides: Partial<CrawlAuditInput> = {}): CrawlAuditInput {
  return {
    origin: ORIGIN,
    siteHosts: ['demo-store.com', 'www.demo-store.com'],
    platformHosted: null,
    crawlComplete: true,
    robots: {
      status: 200,
      found: true,
      sitemaps: [`${ORIGIN}/sitemap.xml`],
      importantPaths: [
        { path: '/', allowed: true },
        { path: '/collections/all', allowed: true },
      ],
    },
    sitemaps: [{ url: `${ORIGIN}/sitemap.xml`, status: 200, kind: 'urlset', entryCount: 2 }],
    pages: [page('/', { pageType: 'HOME', depth: 0 }), page('/products/tee')],
    transport: {
      https: {
        reachable: true,
        authorized: true,
        authorizationError: null,
        protocol: 'TLSv1.3',
        validTo: '2027-06-01T00:00:00.000Z',
        issuer: "Let's Encrypt",
      },
      httpRedirect: { status: 301, location: `${ORIGIN}/`, error: null },
    },
    secrets: [],
    now: '2026-11-30T00:00:00.000Z',
    ...overrides,
  };
}

/** Runs one rule and returns its execution + findings. */
export function run(
  rule: Rule<CrawlAuditInput>,
  data: CrawlAuditInput,
  options?: Record<string, unknown>,
) {
  const result = runRules([rule], data, options ? { [rule.id]: { options } } : {});
  const execution = result.executions[0];
  if (!execution) {
    throw new Error(`Rule ${rule.id} produced no execution`);
  }
  return {
    execution,
    findings: result.findings.map((item) => ({
      ...item.finding,
      severity: item.severity,
      findingType: item.finding.findingType ?? item.rule.findingType,
      confidence: item.confidence,
    })),
  };
}

/** A login page the STANDARD level read, framed by nobody unless a test says otherwise. */
export function loginPage(path: string, overrides: Partial<LoginPage> = {}): LoginPage {
  const url = `${ORIGIN}${path}`;
  return {
    url,
    finalUrl: url,
    status: 200,
    headers: { 'content-security-policy': "frame-ancestors 'none'" },
    passwordField: true,
    offSite: null,
    ...overrides,
  };
}

export function loginScan(
  pages: LoginPage[],
  candidates: string[] = pages.map((login) => login.url),
): LoginScan {
  return { candidates, pages, unreachable: [] };
}
