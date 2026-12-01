import { describe, expect, it } from 'vitest';
import * as H from '../src/rules/seo/hreflang-rules.js';
import * as S from '../src/rules/seo/shopify-rules.js';
import { input, ORIGIN, page, run } from './builders.js';

const url = (path: string) => new URL(path, ORIGIN).href;
const link = (path: string) => ({
  href: url(path),
  internal: true,
  nofollow: false,
  status: 200,
  checkError: null,
  text: null,
});

describe('Shopify SEO rules (P7-02)', () => {
  it('require collection-scoped product URLs to canonicalize to the product, per market', () => {
    const self = page('/collections/shirts/products/tee', { pageType: 'PRODUCT' });
    const good = page('/collections/sale/products/tee', {}, { canonicals: [url('/products/tee')] });
    const market = page(
      '/en-ca/collections/shirts/products/tee',
      {},
      { canonicals: [url('/products/tee')] },
    );
    const result = run(S.collectionProductCanonical, input({ pages: [self, good, market] }));
    expect(result.execution.applicable).toBe(3);
    expect(result.findings.map((finding) => [finding.entityKey, finding.detail])).toEqual([
      [url('/collections/shirts/products/tee'), 'Canonical is /collections/shirts/products/tee'],
      [url('/en-ca/collections/shirts/products/tee'), 'Canonical is /products/tee'],
    ]);
    expect(result.findings[1]?.evidence[2]).toEqual({
      kind: 'url',
      label: 'Expected canonical',
      url: url('/en-ca/products/tee'),
    });
  });

  it('recommend linking products directly instead of through collections', () => {
    const listing = page('/collections/all', {
      pageType: 'COLLECTION',
      links: [link('/collections/all/products/tee'), link('/products/hat')],
    });
    const result = run(S.collectionScopedLinks, input({ pages: [listing] }));
    expect(result.findings).toMatchObject([{ detail: '1 of 2 product links on 1 pages' }]);
    const clean = page('/collections/all', {
      pageType: 'COLLECTION',
      links: [link('/products/hat')],
    });
    expect(run(S.collectionScopedLinks, input({ pages: [clean] })).findings).toEqual([]);
    expect(
      run(S.collectionScopedLinks, input({ pages: [page('/pages/about', { pageType: 'PAGE' })] }))
        .execution.applicable,
    ).toBe(0);
  });

  it('require variant URLs to drop ?variant= in their canonical', () => {
    const self = page('/products/tee?variant=1');
    const good = page('/products/tee?variant=2', {}, { canonicals: [url('/products/tee')] });
    const result = run(S.variantCanonical, input({ pages: [self, good, page('/products/hat')] }));
    expect(result.execution.applicable).toBe(2);
    expect(result.findings.map((finding) => finding.detail)).toEqual([
      'Canonical keeps ?variant= (/products/tee?variant=1)',
    ]);
  });

  it('keep paginated listings self-canonical and indexable', () => {
    const toFirst = page(
      '/collections/all?page=2',
      { pageType: 'COLLECTION' },
      { canonicals: [url('/collections/all')] },
    );
    const noindex = page(
      '/collections/all?page=3',
      { pageType: 'COLLECTION' },
      { metaRobots: 'noindex, follow' },
    );
    const good = page('/collections/all?page=4', { pageType: 'COLLECTION' });
    const first = page(
      '/collections/all?page=1',
      { pageType: 'COLLECTION' },
      { canonicals: [url('/collections/all')] },
    );
    const result = run(S.paginationCanonical, input({ pages: [toFirst, noindex, good, first] }));
    expect(result.execution.applicable).toBe(3);
    expect(result.findings.map((finding) => finding.detail)).toEqual([
      'Canonical is /collections/all',
      'Marked noindex',
    ]);
  });

  it('flag indexable tag, filter and sort URLs but not canonicalized ones', () => {
    const tag = page('/collections/shirts/linen', { pageType: 'COLLECTION' });
    const filtered = page('/collections/shirts?filter.v.price.gte=10&sort_by=price-ascending', {
      pageType: 'COLLECTION',
    });
    const handled = page(
      '/collections/shirts?sort_by=best-selling',
      { pageType: 'COLLECTION' },
      { canonicals: [url('/collections/shirts')] },
    );
    const plain = page('/collections/shirts', { pageType: 'COLLECTION' });
    const result = run(S.facetedUrlIndexable, input({ pages: [tag, filtered, handled, plain] }));
    expect(result.findings.map((finding) => finding.detail)).toEqual([
      'Indexable tag page',
      'Indexable with filter.v.price.gte, sort_by',
    ]);
  });

  it('recommend keeping /collections/all and internal search out of the index', () => {
    const all = page('/collections/all', { pageType: 'COLLECTION' });
    expect(run(S.collectionsAllIndexable, input({ pages: [all] })).findings).toHaveLength(1);
    const hidden = page('/collections/all', { pageType: 'COLLECTION' }, { metaRobots: 'noindex' });
    expect(run(S.collectionsAllIndexable, input({ pages: [hidden] })).findings).toEqual([]);

    const search = page('/search?q=tee', { pageType: 'SEARCH' });
    expect(run(S.searchIndexable, input({ pages: [search] })).findings).toHaveLength(1);
    const noindexed = page('/search?q=hat', { pageType: 'SEARCH' }, { metaRobots: 'noindex' });
    expect(run(S.searchIndexable, input({ pages: [noindexed] })).findings).toEqual([]);
  });
});

describe('hreflang rules (P7-02)', () => {
  const alternates = (...entries: [string, string][]) =>
    entries.map(([lang, path]) => ({ lang, href: url(path) }));

  it('validate language, script and region codes', () => {
    expect(H.hreflangProblem('en')).toBeNull();
    expect(H.hreflangProblem('en-GB')).toBeNull();
    expect(H.hreflangProblem('zh-Hant-TW')).toBeNull();
    expect(H.hreflangProblem('X-Default')).toBeNull();
    expect(H.hreflangProblem('en-UK')).toBe('unknown region “UK” (use GB)');
    expect(H.hreflangProblem('en-EU')).toBe('unknown region “EU”');
    expect(H.hreflangProblem('xx')).toBe('unknown language “xx”');
    expect(H.hreflangProblem('english')).toBe('not a language code (e.g. en, en-GB)');

    const pageWith = page(
      '/en/',
      { pageType: 'HOME' },
      { hreflang: alternates(['en', '/en/'], ['en-UK', '/uk/'], ['english', '/x/']) },
    );
    expect(run(H.hreflangInvalidCode, input({ pages: [pageWith] })).findings[0]?.detail).toBe(
      '2 invalid codes',
    );
  });

  it('require a self reference and return links between alternates', () => {
    const en = page(
      '/en/',
      { pageType: 'HOME' },
      { hreflang: alternates(['en', '/en/'], ['fr', '/fr/'], ['de', '/de/']) },
    );
    const fr = page('/fr/', { pageType: 'HOME' }, { hreflang: alternates(['fr', '/fr/']) });
    const de = page(
      '/de/',
      { pageType: 'HOME' },
      { hreflang: alternates(['de', '/de/'], ['en', '/en/']) },
    );
    const data = input({ pages: [en, fr, de] });
    const missing = run(H.hreflangMissingReturn, data);
    expect(missing.findings.map((finding) => [finding.entityKey, finding.detail])).toEqual([
      [url('/en/'), '1 alternate without a return link'],
    ]);
    expect(missing.findings[0]?.evidence[1]).toMatchObject({ items: [`fr → ${url('/fr/')}`] });

    const noSelf = page('/es/', { pageType: 'HOME' }, { hreflang: alternates(['en', '/en/']) });
    expect(
      run(H.hreflangMissingSelf, input({ pages: [noSelf, en] })).findings.map(
        (finding) => finding.entityKey,
      ),
    ).toEqual([url('/es/')]);
  });

  it('require alternates to be live, direct and indexable', () => {
    const en = page(
      '/en/',
      { pageType: 'HOME' },
      {
        hreflang: alternates(
          ['en', '/en/'],
          ['fr', '/fr/'],
          ['de', '/de/'],
          ['it', '/it/'],
          ['es', '/es/'],
        ),
      },
    );
    const fr = page('/fr/', { status: 404 });
    const de = page('/de/', { finalUrl: url('/de-de/') });
    const it_ = page('/it/', {}, { metaRobots: 'noindex' });
    const es = page('/es/', {}, { canonicals: [url('/en/')] });
    const result = run(H.hreflangBrokenTarget, input({ pages: [en, fr, de, it_, es] }));
    expect(result.findings[0]?.evidence[1]).toMatchObject({
      items: [
        `fr → ${url('/fr/')}: HTTP 404`,
        `de → ${url('/de/')}: redirects to ${url('/de-de/')}`,
        `it → ${url('/it/')}: marked noindex`,
        `es → ${url('/es/')}: canonicalizes to ${url('/en/')}`,
      ],
    });
  });

  it('recommend an x-default alternate', () => {
    const en = page('/en/', { pageType: 'HOME' }, { hreflang: alternates(['en', '/en/']) });
    expect(run(H.hreflangXDefaultMissing, input({ pages: [en] })).findings).toHaveLength(1);
    const withDefault = page(
      '/en/',
      { pageType: 'HOME' },
      { hreflang: alternates(['en', '/en/'], ['x-default', '/en/']) },
    );
    expect(run(H.hreflangXDefaultMissing, input({ pages: [withDefault] })).findings).toEqual([]);
    expect(run(H.hreflangXDefaultMissing, input()).execution.applicable).toBe(0);
  });
});

describe('platform domain redirect (P7-02)', () => {
  const probe = (status: number | null, location: string | null = null) => ({
    domain: 'demo.myshopify.com',
    url: 'https://demo.myshopify.com/',
    status,
    location,
    error: status === null ? 'ECONNREFUSED' : null,
  });
  const judge = (platformDomain: ReturnType<typeof probe> | null) =>
    run(S.platformDomainRedirect, input({ platformDomain }));

  it('passes a permanent redirect to the store and flags everything else', () => {
    expect(judge(probe(301, `${ORIGIN}/`)).findings).toEqual([]);
    expect(judge(probe(200)).findings).toMatchObject([
      { severity: 'HIGH', detail: 'Serves the store (HTTP 200) instead of redirecting' },
    ]);
    expect(judge(probe(302, `${ORIGIN}/`)).findings).toMatchObject([
      { severity: 'MEDIUM', findingType: 'WARNING', detail: 'Temporary redirect (HTTP 302)' },
    ]);
    expect(judge(probe(301, 'https://other-store.example/')).findings).toMatchObject([
      { detail: 'Redirects to other-store.example, not to this store' },
    ]);
  });

  it('skips answers that say nothing about the redirect setting', () => {
    expect(judge(null).execution.applicable).toBe(0);
    expect(judge(probe(null)).execution.applicable).toBe(0);
    expect(judge(probe(404)).execution.applicable).toBe(0);
    expect(judge(probe(302, '/password')).execution.applicable).toBe(0);
  });
});
