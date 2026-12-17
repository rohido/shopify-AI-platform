import { describe, expect, it } from 'vitest';
import { runRules, SEO_RULES } from '../src/index.js';
import * as rules from '../src/rules/seo/page-rules.js';
import * as site from '../src/rules/seo/site-rules.js';
import { input, ORIGIN, page, run } from './builders.js';

const url = (path: string) => new URL(path, ORIGIN).href;

describe('SEO rule pack', () => {
  it('raises nothing on a healthy store (negative case for every rule)', () => {
    const result = runRules(SEO_RULES, input());
    expect(result.findings).toEqual([]);
    expect(result.executions.filter((e) => e.status === 'ERRORED')).toEqual([]);
  });

  it('collapses a redirecting URL into its target document', () => {
    const target = page('/products/tee');
    const source = page(
      '/old-tee',
      { finalUrl: target.url },
      { ...target.meta, redirects: [{ url: url('/old-tee'), status: 301, location: target.url }] },
    );
    const { findings, execution } = run(rules.titleDuplicate, input({ pages: [target, source] }));
    expect(findings).toEqual([]);
    expect(execution.applicable).toBe(1);
  });
});

describe('titles', () => {
  it('flags a missing title, keyed by page URL', () => {
    const { findings } = run(
      rules.titleMissing,
      input({ pages: [page('/a', {}, { title: null, titleCount: 0 })] }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      entityKey: url('/a'),
      pageUrl: url('/a'),
      severity: 'HIGH',
    });
  });

  it('flags an empty title but leaves a missing one to seo.title.missing', () => {
    const empty = page('/a', {}, { title: '   ', titleCount: 1 });
    const missing = page('/b', {}, { title: null, titleCount: 0 });
    const { findings, execution } = run(rules.titleEmpty, input({ pages: [empty, missing] }));
    expect(findings.map((f) => f.entityKey)).toEqual([url('/a')]);
    expect(execution.applicable).toBe(1);
  });

  it('clusters duplicate titles ignoring case and spacing, excluding noindex pages', () => {
    const pages = [
      page('/a', {}, { title: 'Summer Sale' }),
      page('/b', {}, { title: '  summer   SALE ' }),
      page('/c', {}, { title: 'Summer Sale', metaRobots: 'noindex' }),
      page('/d'),
    ];
    const { findings, execution } = run(rules.titleDuplicate, input({ pages }));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.entityKey).toMatch(/^title:[0-9a-f]{16}$/);
    expect(findings[0]?.evidence[1]).toMatchObject({ kind: 'list', items: [url('/a'), url('/b')] });
    expect(execution).toMatchObject({ applicable: 3, failed: 2 });
  });

  it('checks title length against tunable options and ignores invalid overrides', () => {
    const short = input({ pages: [page('/a', {}, { title: 'Tee' })] });
    expect(run(rules.titleLength, short).findings[0]).toMatchObject({
      severity: 'LOW',
      detail: expect.stringContaining('short'),
    });
    expect(run(rules.titleLength, short, { min: 2, max: 70 }).findings).toEqual([]);
    expect(run(rules.titleLength, short, { min: 90, max: 10 }).findings).toHaveLength(1);
  });
});

describe('meta descriptions', () => {
  it('flags missing descriptions on indexable pages only', () => {
    const pages = [
      page('/a', {}, { metaDescription: null }),
      page('/b', {}, { metaDescription: null, metaRobots: 'noindex,follow' }),
    ];
    expect(
      run(rules.metaDescriptionMissing, input({ pages })).findings.map((f) => f.entityKey),
    ).toEqual([url('/a')]);
  });

  it('clusters duplicate descriptions', () => {
    const text = 'The same description repeated on two pages of the store for testing.';
    const pages = [
      page('/a', {}, { metaDescription: text }),
      page('/b', {}, { metaDescription: text }),
    ];
    expect(run(rules.metaDescriptionDuplicate, input({ pages })).findings).toHaveLength(1);
  });

  it('flags long descriptions', () => {
    const pages = [page('/a', {}, { metaDescription: 'x'.repeat(200) })];
    expect(run(rules.metaDescriptionLength, input({ pages })).findings[0]?.detail).toContain(
      'long',
    );
  });
});

describe('headings', () => {
  it('flags a missing H1 but not on utility pages', () => {
    const pages = [
      page('/a', {}, { headings: [{ level: 2, text: 'Hi' }] }),
      page('/cart', { pageType: 'CART' }, { headings: [] }),
    ];
    expect(run(rules.h1Missing, input({ pages })).findings.map((f) => f.entityKey)).toEqual([
      url('/a'),
    ]);
  });

  it('treats multiple H1s as a recommendation', () => {
    const pages = [
      page(
        '/a',
        {},
        {
          headings: [
            { level: 1, text: 'One' },
            { level: 1, text: 'Two' },
          ],
        },
      ),
    ];
    expect(run(rules.h1Multiple, input({ pages })).findings[0]).toMatchObject({
      severity: 'LOW',
      detail: '2 H1 headings',
    });
  });

  it('flags empty headings', () => {
    const pages = [
      page(
        '/a',
        {},
        {
          headings: [
            { level: 1, text: 'One' },
            { level: 2, text: ' ' },
          ],
        },
      ),
    ];
    expect(run(rules.headingEmpty, input({ pages })).findings).toHaveLength(1);
  });

  it('flags skipped levels but allows going back up', () => {
    const skipped = page(
      '/a',
      {},
      {
        headings: [
          { level: 1, text: 'A' },
          { level: 3, text: 'C' },
        ],
      },
    );
    const fine = page(
      '/b',
      {},
      {
        headings: [
          { level: 1, text: 'A' },
          { level: 2, text: 'B' },
          { level: 3, text: 'C' },
          { level: 2, text: 'D' },
        ],
      },
    );
    expect(
      run(rules.headingSkippedLevel, input({ pages: [skipped, fine] })).findings.map(
        (f) => f.entityKey,
      ),
    ).toEqual([url('/a')]);
  });
});

describe('canonical & indexability', () => {
  it('flags a missing canonical except on noindex pages', () => {
    const pages = [
      page('/a', {}, { canonicals: [] }),
      page('/b', {}, { canonicals: [], metaRobots: 'noindex' }),
    ];
    expect(run(rules.canonicalMissing, input({ pages })).findings.map((f) => f.entityKey)).toEqual([
      url('/a'),
    ]);
  });

  it('flags conflicting canonicals but not a repeated identical one', () => {
    const pages = [
      page('/a', {}, { canonicals: [url('/a'), url('/x')] }),
      page('/b', {}, { canonicals: [url('/b'), url('/b')] }),
    ];
    expect(run(rules.canonicalMultiple, input({ pages })).findings.map((f) => f.entityKey)).toEqual(
      [url('/a')],
    );
  });

  it('flags a canonical pointing at an error page or a redirect', () => {
    const gone = page('/gone', { status: 404, parsed: true });
    const moved = page(
      '/moved',
      { finalUrl: url('/new') },
      {
        canonicals: [url('/new')],
        redirects: [{ url: url('/moved'), status: 301, location: url('/new') }],
      },
    );
    const a = page('/a', {}, { canonicals: [gone.url] });
    const b = page('/b', {}, { canonicals: [moved.url] });
    const data = input({ pages: [gone, moved, a, b] });
    expect(run(rules.canonicalNon200, data).findings.map((f) => f.entityKey)).toEqual([url('/a')]);
    expect(run(rules.canonicalToRedirect, data).findings.map((f) => f.entityKey)).toEqual([
      url('/b'),
    ]);
  });

  it('skips canonical target checks when the target was not crawled', () => {
    const data = input({ pages: [page('/a', {}, { canonicals: [url('/elsewhere')] })] });
    expect(run(rules.canonicalNon200, data).execution.status).toBe('NOT_APPLICABLE');
  });

  it('closes what no longer applies to a page, but not what this crawl can’t decide', () => {
    // A title can't be too long once the page is out of the index, or has no title.
    const data = input({
      pages: [
        page('/hidden', {}, { metaRobots: 'noindex' }),
        page('/untitled', {}, { title: '', titleCount: 0 }),
        page('/a', {}, { canonicals: [url('/elsewhere')] }),
      ],
    });
    const lookedAt = (rule: typeof rules.titleLength) =>
      [...run(rule, data).execution.checked].sort();
    expect(lookedAt(rules.titleLength)).toEqual([url('/a'), url('/hidden'), url('/untitled')]);
    // Where `/elsewhere` leads, this crawl didn't see.
    expect(lookedAt(rules.canonicalNon200)).toEqual([url('/hidden'), url('/untitled')]);
  });

  it('flags cross-domain canonicals but accepts the www variant', () => {
    const pages = [
      page('/a', {}, { canonicals: ['https://other.com/a'] }),
      page('/b', {}, { canonicals: ['https://www.demo-store.com/b'] }),
    ];
    expect(
      run(rules.canonicalCrossDomain, input({ pages })).findings.map((f) => f.entityKey),
    ).toEqual([url('/a')]);
  });

  it('flags noindex (meta or header) on important templates only', () => {
    const pages = [
      page('/products/a', {}, { metaRobots: 'noindex' }),
      page('/products/b', {}, { headers: { 'x-robots-tag': 'noindex' } }),
      page('/search', { pageType: 'SEARCH' }, { metaRobots: 'noindex' }),
    ];
    const { findings } = run(rules.noindexImportant, input({ pages }));
    expect(findings.map((f) => f.entityKey)).toEqual([url('/products/a'), url('/products/b')]);
    expect(findings[1]?.evidence[1]).toMatchObject({ value: 'X-Robots-Tag: noindex' });
  });

  it('flags noindex combined with a canonical elsewhere', () => {
    const pages = [
      page('/a', {}, { metaRobots: 'noindex', canonicals: [url('/b')] }),
      page('/c', {}, { metaRobots: 'noindex' }),
    ];
    expect(
      run(rules.canonicalNoindexConflict, input({ pages })).findings.map((f) => f.entityKey),
    ).toEqual([url('/a')]);
  });
});

describe('images, template and URLs', () => {
  it('flags images without alt, allowing decorative alt="" and tracking pixels', () => {
    const pages = [
      page('/a', {
        images: [
          { src: `${ORIGIN}/a.jpg`, alt: null, width: null, height: null },
          { src: `${ORIGIN}/b.jpg`, alt: '', width: null, height: null },
          { src: `${ORIGIN}/px.gif`, alt: null, width: '1', height: '1' },
        ],
      }),
      page('/b', { images: [{ src: `${ORIGIN}/px.gif`, alt: null, width: '1', height: '1' }] }),
    ];
    const { findings, execution } = run(rules.imagesMissingAlt, input({ pages }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ entityKey: url('/a'), detail: '1 of 2 images' });
    expect(execution.applicable).toBe(1);
  });

  it('reports a missing lang once for the whole site', () => {
    const pages = [
      page('/a', {}, { htmlLang: null }),
      page('/b', {}, { htmlLang: null }),
      page('/c'),
    ];
    const { findings, execution } = run(rules.htmlLangMissing, input({ pages }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ entityKey: 'site', detail: '2 of 3 pages' });
    expect(execution).toMatchObject({ applicable: 3, failed: 2 });
  });

  it('flags missing viewport and incomplete Open Graph tags', () => {
    const pages = [page('/a', {}, { viewport: null, openGraph: { 'og:title': 'A' } })];
    expect(run(rules.viewportMissing, input({ pages })).findings).toHaveLength(1);
    expect(run(rules.openGraphMissing, input({ pages })).findings).toHaveLength(1);
  });

  it('recommends cleaner handles (case, underscores, -copy, IDs) with a tunable length', () => {
    const pages = [
      page('/products/Blue_Shirt'),
      page('/products/tee-copy'),
      page('/products/123456'),
      page('/products/organic-tee'),
    ];
    const { findings } = run(rules.handleQuality, input({ pages }));
    expect(findings.map((f) => f.detail)).toEqual([
      'uppercase letters, underscores',
      'looks like a duplicated item ("-copy")',
      'ID-like handle',
    ]);
    // The platform makes the address of a tag page, from the tag: nothing to edit there.
    const tagPage = page('/collections/all/mood_calm', { pageType: 'COLLECTION' });
    expect(run(rules.handleQuality, input({ pages: [tagPage] })).findings).toEqual([]);
    expect(
      run(rules.handleQuality, input({ pages: [page('/products/organic-tee')] }), { maxLength: 20 })
        .findings,
    ).toHaveLength(1);
  });
});

describe('HTTP status', () => {
  const home = (links: string[]) =>
    page('/', {
      pageType: 'HOME',
      links: links.map((href) => ({
        href,
        internal: true,
        nofollow: false,
        status: null,
        checkError: null,
        text: 'link',
      })),
    });

  it('flags 4xx pages with where they are linked from, ignoring 429 throttling', () => {
    const pages = [
      home([url('/missing')]),
      page('/missing', { status: 404 }),
      page('/busy', { status: 429 }),
    ];
    const { findings } = run(site.statusClientError, input({ pages }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      entityKey: url('/missing'),
      title: 'URL returns HTTP 404',
    });
    expect(findings[0]?.evidence).toContainEqual({
      kind: 'list',
      label: 'Linked from',
      items: [url('/')],
    });
  });

  it('leaves canonical-only targets to the canonical checks, but explains linked ones', () => {
    const declaring = page('/a', {}, { canonicals: [url('/gone')] });
    const onlyCanonical = input({ pages: [declaring, page('/gone', { status: 404 })] });
    expect(run(site.statusClientError, onlyCanonical).findings).toEqual([]);
    expect(run(rules.canonicalNon200, onlyCanonical).findings.map((f) => f.entityKey)).toEqual([
      url('/a'),
    ]);

    const linked = input({
      pages: [declaring, home([url('/gone')]), page('/gone', { status: 404 })],
    });
    expect(run(site.statusClientError, linked).findings[0]?.evidence).toContainEqual({
      kind: 'list',
      label: 'Declared canonical by',
      items: [url('/a')],
    });
  });

  it('flags 5xx pages', () => {
    expect(
      run(site.statusServerError, input({ pages: [page('/boom', { status: 503 })] })).findings,
    ).toHaveLength(1);
  });

  it('flags fetch failures but not robots-skipped URLs', () => {
    const pages = [
      page('/slow', { status: null, error: 'TIMEOUT: timed out', parsed: false, meta: null }),
      page('/cart', {
        status: null,
        error: 'ROBOTS_DISALLOWED: Blocked by robots.txt',
        parsed: false,
        meta: null,
      }),
    ];
    const { findings, execution } = run(site.statusUnreachable, input({ pages }));
    expect(findings.map((f) => f.entityKey)).toEqual([url('/slow')]);
    expect(findings[0]?.detail).toBe('TIMEOUT');
    expect(execution.applicable).toBe(1);
  });
});

describe('redirects', () => {
  const hops = (...statuses: number[]) =>
    statuses.map((status, i) => ({ url: url(`/r${i}`), status, location: url(`/r${i + 1}`) }));

  it('flags chains of more than one hop', () => {
    const pages = [
      page('/old', { finalUrl: url('/new') }, { redirects: hops(301, 301) }),
      page('/one', { finalUrl: url('/x') }, { redirects: hops(301) }),
    ];
    const { findings, execution } = run(site.redirectChain, input({ pages }));
    expect(findings.map((f) => f.title)).toEqual(['Redirect chain with 2 hops']);
    expect(execution.applicable).toBe(2);
  });

  it('flags loops as defects', () => {
    const pages = [
      page(
        '/loop-a',
        { status: 301, parsed: false },
        { redirects: hops(301, 301), redirectError: 'LOOP' },
      ),
    ];
    expect(run(site.redirectLoop, input({ pages })).findings[0]).toMatchObject({
      title: 'Redirect loop',
      severity: 'HIGH',
    });
  });

  it('recommends permanent redirects for internal moves only', () => {
    const pages = [
      page('/temp', { finalUrl: url('/x') }, { redirects: hops(302) }),
      page('/away', { finalUrl: 'https://other.com/' }, { redirects: hops(302) }),
    ];
    const { findings, execution } = run(site.redirectTemporary, input({ pages }));
    expect(findings.map((f) => f.entityKey)).toEqual([url('/temp')]);
    expect(execution.applicable).toBe(1);
  });
});

describe('links', () => {
  const link = (
    href: string,
    status: number | null,
    checkError: string | null = null,
    internal = true,
  ) => ({
    href,
    internal,
    nofollow: false,
    status,
    checkError,
    text: 'Shop now',
  });

  it('flags broken internal targets that were link-checked, not crawled', () => {
    const pages = [
      page('/', {
        pageType: 'HOME',
        links: [link(url('/gone'), 404), link(url('/members'), 403), link(url('/missing'), 404)],
      }),
      page('/missing', { status: 404 }),
    ];
    const { findings, execution } = run(site.brokenInternalLinks, input({ pages }));
    expect(findings.map((f) => f.entityKey)).toEqual([url('/gone')]);
    expect(findings[0]?.evidence[2]).toMatchObject({
      kind: 'table',
      rows: [[url('/'), 'Shop now']],
    });
    expect(execution.applicable).toBe(2);
  });

  it('flags dead external links but not bot-blocked or non-HTTP ones', () => {
    const pages = [
      page('/', {
        pageType: 'HOME',
        links: [
          link('https://gone.example/', 404, null, false),
          link('https://blocked.example/', 403, null, false),
          link('https://nxdomain.example/', null, 'ENOTFOUND', false),
          link('mailto:hi@example.com', null, 'UNSUPPORTED_PROTOCOL', false),
          link('https://unchecked.example/', null, null, false),
        ],
      }),
    ];
    const { findings, execution } = run(site.brokenExternalLinks, input({ pages }));
    expect(findings.map((f) => [f.entityKey, f.confidence])).toEqual([
      ['https://gone.example/', 1],
      ['https://nxdomain.example/', 0.7],
    ]);
    expect(execution.applicable).toBe(4);
  });
});

describe('robots.txt', () => {
  it('reports a missing robots.txt as a low warning and a 5xx as a defect', () => {
    const missing = input({
      robots: { status: 404, found: false, sitemaps: [], importantPaths: [] },
    });
    expect(run(site.robotsMissing, missing).findings[0]).toMatchObject({
      severity: 'LOW',
      title: 'robots.txt not found',
    });
    const failing = input({
      robots: { status: 503, found: false, sitemaps: [], importantPaths: [] },
    });
    expect(run(site.robotsMissing, failing).findings[0]).toMatchObject({
      severity: 'HIGH',
      findingType: 'DEFECT',
    });
    expect(run(site.robotsMissing, input({ robots: null })).execution.status).toBe(
      'NOT_APPLICABLE',
    );
  });

  it('flags blocked important paths; blocking "/" is critical', () => {
    const data = input({
      robots: {
        status: 200,
        found: true,
        sitemaps: [],
        importantPaths: [
          { path: '/', allowed: false },
          { path: '/collections/all', allowed: false },
          { path: '/blogs/news', allowed: true },
        ],
      },
    });
    const { findings, execution } = run(site.robotsBlocksImportant, data);
    expect(findings.map((f) => [f.entityKey, f.severity])).toEqual([
      ['robots:/', 'CRITICAL'],
      ['robots:/collections/all', 'HIGH'],
    ]);
    expect(execution).toMatchObject({ applicable: 3, failed: 2 });
  });
});

describe('sitemaps', () => {
  it('flags a missing sitemap and unreadable child files', () => {
    expect(run(site.sitemapMissing, input({ sitemaps: [] })).findings[0]?.entityKey).toBe(
      'sitemap',
    );
    const partial = input({
      sitemaps: [
        { url: `${ORIGIN}/sitemap.xml`, status: 200, kind: 'index', entryCount: 2 },
        { url: `${ORIGIN}/sitemap_products.xml`, status: 404, kind: 'unreachable', entryCount: 0 },
      ],
    });
    expect(
      run(site.sitemapMissing, partial).findings.map((f) => [f.entityKey, f.severity]),
    ).toEqual([[`sitemap-file:${ORIGIN}/sitemap_products.xml`, 'LOW']]);
  });

  it('recommends referencing the sitemap in robots.txt', () => {
    const data = input({ robots: { status: 200, found: true, sitemaps: [], importantPaths: [] } });
    expect(run(site.sitemapNotInRobots, data).findings).toHaveLength(1);
    expect(run(site.sitemapNotInRobots, input({ robots: null })).execution.status).toBe(
      'NOT_APPLICABLE',
    );
  });

  it('lists sitemap URLs that are broken, redirected, noindex, blocked or canonicalized', () => {
    const pages = [
      page('/ok', { inSitemap: true }),
      page('/404', { inSitemap: true, status: 404 }),
      page(
        '/moved',
        { inSitemap: true, finalUrl: url('/ok') },
        { redirects: [{ url: url('/moved'), status: 301, location: url('/ok') }] },
      ),
      page('/hidden', { inSitemap: true }, { metaRobots: 'noindex' }),
      page('/blocked', {
        inSitemap: true,
        status: null,
        error: 'ROBOTS_DISALLOWED: Blocked',
        parsed: false,
        meta: null,
      }),
      page('/variant', { inSitemap: true }, { canonicals: [url('/ok')] }),
    ];
    const { findings, execution } = run(site.sitemapInvalidEntries, input({ pages }));
    expect(execution).toMatchObject({ applicable: 6, failed: 5 });
    const table = findings[0]?.evidence[0];
    expect(table).toMatchObject({ kind: 'table' });
    expect(table?.kind === 'table' ? table.rows.map((row) => row[1]) : []).toEqual([
      'Returns HTTP 404',
      `Redirects to ${url('/ok')}`,
      'Marked noindex',
      'Blocked by robots.txt',
      `Canonical points to ${url('/ok')}`,
    ]);
  });
});
