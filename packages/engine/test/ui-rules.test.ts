import type { ImageFact, LayoutFacts } from '@qa/core';
import { describe, expect, it } from 'vitest';
import {
  type CrawledPage,
  hasShop,
  runRules,
  sampleTemplates,
  searchTermFrom,
  UI_RULES,
  type UiAuditInput,
  type UiCapture,
  uiFacts,
} from '../src/index.js';
import * as U from '../src/ui/rules.js';

const box = (x = 0, y = 0, width = 100, height = 40) => ({ x, y, width, height });
const el = (selector: string, text = '', b = box()) => ({ selector, tag: 'div', text, box: b });

function layout(overrides: Partial<LayoutFacts> = {}, width = 1440): LayoutFacts {
  return {
    viewport: { width, height: 900, dpr: width < 600 ? 2 : 1 },
    scrollWidth: width,
    scrollHeight: 2000,
    overflowing: [],
    obscuredControls: [],
    masks: [],
    captureVersion: 1,
    clippedText: [],
    smallTargets: [],
    smallText: [],
    images: [],
    ...overrides,
  };
}

function image(overrides: Partial<ImageFact> = {}): ImageFact {
  return {
    ...el('img.hero', 'Hero', box(0, 0, 600, 600)),
    tag: 'img',
    src: 'https://cdn.shopify.com/hero.jpg',
    naturalWidth: 1200,
    naturalHeight: 1200,
    responsive: false,
    objectFit: 'fill',
    broken: false,
    hasDimensions: true,
    suggested: false,
    overflowsContainer: false,
    ...overrides,
  };
}

let seq = 0;
function capture(
  facts: LayoutFacts | null,
  viewport = { name: 'desktop', width: 1440, height: 900 },
): UiCapture {
  seq += 1;
  return {
    id: `cap-${seq}`,
    testRunId: 'run-1',
    pageUrl: `https://demo-store.com/products/p-${seq}`,
    pageType: 'PRODUCT',
    viewport,
    layout: facts,
    error: facts ? null : 'Timeout 30000ms exceeded',
    screenshot: facts ? { width: viewport.width, height: 2000 } : null,
    visual: null,
  };
}
const MOBILE = { name: 'mobile', width: 390, height: 844 };
const input = (...captures: UiCapture[]): UiAuditInput => ({
  captures,
  now: '2026-11-30T10:00:00Z',
});
const run = (
  rule: (typeof UI_RULES)[number],
  data: UiAuditInput,
  options?: Record<string, unknown>,
) => {
  const result = runRules([rule], data, options ? { [rule.id]: { options } } : {});
  return {
    execution: result.executions[0],
    findings: result.findings.map((f) => ({ ...f.finding, severity: f.severity })),
  };
};

describe('UI rules', () => {
  it('raise nothing on a clean capture', () => {
    const result = runRules(UI_RULES, input(capture(layout()), capture(layout({}, 390), MOBILE)));
    expect(result.findings).toEqual([]);
    expect(result.executions.every((execution) => execution.status !== 'ERRORED')).toBe(true);
  });

  it('separates sideways scrolling from content cut off at the edge', () => {
    const wide = el('main > div.promo', 'Free shipping', box(0, 300, 520, 60));
    const scrolls = capture(
      layout(
        { scrollWidth: 520, overflowing: [{ ...wide, overflowPx: 130, partlyVisible: true }] },
        390,
      ),
      MOBILE,
    );
    const clipped = capture(
      layout({ overflowing: [{ ...wide, overflowPx: 130, partlyVisible: true }] }, 390),
      MOBILE,
    );
    const offCanvas = capture(
      layout({ overflowing: [{ ...wide, overflowPx: 300, partlyVisible: false }] }, 390),
      MOBILE,
    );
    const data = input(scrolls, clipped, offCanvas);

    const scroll = run(U.horizontalScroll, data).findings;
    expect(scroll.map((f) => f.entityKey)).toEqual([`${scrolls.pageUrl} @mobile`]);
    expect(scroll[0]?.detail).toBe('Page is 520px wide on a 390px screen');
    expect(scroll[0]?.evidence[0]).toMatchObject({
      kind: 'screenshot',
      captureId: scrolls.id,
      boxes: [
        { x: 0, y: 300, width: 520, height: 60, label: 'main > div.promo “Free shipping” +130px' },
      ],
    });
    expect(run(U.contentCutOff, data).findings.map((f) => f.entityKey)).toEqual([
      `${clipped.pageUrl} @mobile`,
    ]);
  });

  it('flags covered controls and clipped text', () => {
    const data = input(
      capture(
        layout({
          obscuredControls: [
            {
              control: el('a.size-guide', 'Size guide'),
              coveredBy: el('button.chat', 'Chat with us'),
            },
          ],
          clippedText: [el('p.care', 'This care text is cut')],
        }),
      ),
    );
    expect(run(U.obscuredControls, data).findings[0]?.evidence[1]).toMatchObject({
      items: ['a.size-guide “Size guide” covered by button.chat “Chat with us”'],
    });
    expect(run(U.clippedText, data).findings[0]?.detail).toBe('1 element');
  });

  it('checks tap targets and text size on mobile only', () => {
    const facts = {
      smallTargets: [el('a.icon', 'i', box(0, 0, 16, 16))],
      smallText: [{ ...el('p.fine', 'VAT'), fontSize: 10 }],
    };
    const data = input(capture(layout(facts)), capture(layout(facts, 390), MOBILE));
    const targets = run(U.smallTapTargets, data);
    expect(targets.findings.map((f) => f.entityKey)).toEqual([expect.stringContaining('@mobile')]);
    expect(targets.execution?.applicable).toBe(1);
    expect(run(U.smallText, data).findings).toHaveLength(1);
    expect(run(U.smallText, data, { minFontPx: 10 }).findings).toEqual([]);
  });

  it('judges images: broken, distorted, upscaled, without dimensions, spilling out', () => {
    const data = input(
      capture(
        layout(
          {
            images: [
              image({ selector: 'img.ok' }),
              image({ selector: 'img.broken', broken: true, naturalWidth: 0, naturalHeight: 0 }),
              image({
                selector: 'img.stretched',
                naturalWidth: 800,
                naturalHeight: 400,
                box: box(0, 0, 200, 200),
              }),
              image({
                selector: 'img.cover',
                naturalWidth: 800,
                naturalHeight: 400,
                objectFit: 'cover',
                box: box(0, 0, 200, 200),
              }),
              image({
                selector: 'img.tiny',
                naturalWidth: 100,
                naturalHeight: 100,
                box: box(0, 0, 300, 300),
              }),
              image({
                selector: 'img.icon',
                src: '/icon.svg',
                naturalWidth: 24,
                naturalHeight: 24,
                box: box(0, 0, 300, 300),
              }),
              // Four fifths of the pixels the screen could draw: nobody sees the difference.
              image({
                selector: 'img.nearly',
                naturalWidth: 480,
                naturalHeight: 480,
                box: box(0, 0, 300, 300),
              }),
              image({ selector: 'img.nodims', hasDimensions: false }),
              image({ selector: 'img.spill', overflowsContainer: true }),
            ],
          },
          390,
        ),
        MOBILE,
      ),
    );
    const labels = (rule: (typeof UI_RULES)[number]) =>
      (run(rule, data).findings[0]?.evidence[1] as { items?: string[] } | undefined)?.items ?? [];
    expect(labels(U.brokenImages)).toEqual(['https://cdn.shopify.com/hero.jpg']);
    expect(labels(U.distortedImages)).toEqual([
      expect.stringContaining('file 800×400, shown 200×200'),
    ]);
    // 600 CSS px at 2× needs 1200 px: the 1200 px files pass; the 100 px file is upscaled; SVGs never are.
    expect(labels(U.upscaledImages)).toEqual([
      expect.stringContaining('file 100×100px, needs 600×600px'),
    ]);
    expect(run(U.imagesWithoutDimensions, data).findings).toHaveLength(1);
    expect(run(U.imagesOverflowContainer, data).findings).toHaveLength(1);
    expect(run(U.distortedImages, data, { tolerance: 0.5 }).findings).toEqual([]);
  });

  it('leaves the files of suggested products alone: the next visit shows others', () => {
    const tiny = { naturalWidth: 100, naturalHeight: 100, suggested: true };
    const huge = {
      naturalWidth: 4000,
      naturalHeight: 4000,
      box: box(0, 0, 300, 300),
      suggested: true,
    };
    const data = input(capture(layout({ images: [image(tiny), image(huge)] })));
    expect(run(U.upscaledImages, data).findings).toEqual([]);
    expect(run(U.imagesOversizedDelivery, data).findings).toEqual([]);
    // One that doesn't load is worth knowing about wherever it is met.
    const broken = input(capture(layout({ images: [image({ broken: true, suggested: true })] })));
    expect(run(U.brokenImages, broken).findings).toHaveLength(1);
  });

  it('flags images downloaded far larger than their slot (P8-04)', () => {
    const data = input(
      capture(
        layout(
          {
            images: [
              // 300 CSS px at 2× needs 600 px: a 2400 px file is 4× too big.
              image({
                selector: 'img.card',
                naturalWidth: 2400,
                naturalHeight: 2400,
                box: box(0, 0, 300, 300),
              }),
              // 1000 px for a 600 px slot is within the factor.
              image({
                selector: 'img.ok',
                naturalWidth: 1000,
                naturalHeight: 1000,
                box: box(0, 0, 300, 300),
              }),
              // A srcset offers smaller files: the browser chose (or reused a cached) big one.
              image({
                selector: 'img.srcset',
                responsive: true,
                naturalWidth: 2400,
                naturalHeight: 2400,
                box: box(0, 0, 300, 300),
              }),
              // Small files and vectors aren't worth resizing.
              image({
                selector: 'img.thumb',
                naturalWidth: 640,
                naturalHeight: 640,
                box: box(0, 0, 80, 80),
              }),
              image({
                selector: 'img.logo',
                src: '/logo.svg',
                naturalWidth: 2000,
                naturalHeight: 800,
                box: box(0, 0, 100, 40),
              }),
            ],
          },
          390,
        ),
        MOBILE,
      ),
    );
    const [finding] = run(U.imagesOversizedDelivery, data).findings;
    expect(finding?.detail).toBe('1 image');
    expect((finding?.evidence[1] as { items?: string[] } | undefined)?.items).toEqual([
      expect.stringContaining('file 2400×2400px for a 600×600px slot'),
    ]);
    expect(run(U.imagesOversizedDelivery, data, { factor: 5 }).findings).toEqual([]);
  });

  it('reports captures that failed as information and skips them elsewhere', () => {
    const failed = capture(null);
    const data = input(failed, capture(layout()));
    expect(run(U.captureFailed, data).findings).toMatchObject([
      {
        entityKey: `${failed.pageUrl} @desktop`,
        severity: 'INFO',
        detail: 'Timeout 30000ms exceeded',
      },
    ]);
    expect(run(U.horizontalScroll, data).execution?.applicable).toBe(1);
    expect(uiFacts(data, 1234)).toEqual({
      kind: 'UI',
      pages: 2,
      viewports: ['desktop'],
      captures: 2,
      failedCaptures: 1,
      durationMs: 1234,
      aiUxReview: null,
      design: null,
    });
  });
});

describe('template sampling', () => {
  const page = (
    path: string,
    pageType: CrawledPage['pageType'],
    depth = 1,
    title: string | null = null,
  ) => ({
    url: `https://demo-store.com${path}`,
    pageType,
    depth,
    title,
  });
  const pages: CrawledPage[] = [
    page('/', 'HOME', 0),
    page('/products/linen-shirt', 'PRODUCT', 1, 'Linen Shirt — Demo Store'),
    page('/products/wool-hat', 'PRODUCT', 2),
    page('/products/socks', 'PRODUCT', 2),
    page('/collections/all', 'COLLECTION', 1),
    page('/pages/about', 'PAGE', 1),
    page('/blogs/news/hello', 'ARTICLE', 2),
  ];

  it('always covers home, cart and search, then templates by priority', () => {
    const sample = sampleTemplates(pages, {
      origin: 'https://demo-store.com',
      shop: true,
      perPageType: 2,
      maxPages: 15,
    });
    expect(
      sample.map((item) => `${item.pageType} ${item.url.replace('https://demo-store.com', '')}`),
    ).toEqual([
      'HOME /',
      'PRODUCT /products/linen-shirt',
      'COLLECTION /collections/all',
      'CART /cart',
      'SEARCH /search?q=linen',
      'PAGE /pages/about',
      'ARTICLE /blogs/news/hello',
      'PRODUCT /products/socks',
    ]);
  });

  it('keeps variety under a tight cap, and searches for nothing it doesn’t know', () => {
    const sample = sampleTemplates(pages, {
      origin: 'https://demo-store.com/',
      shop: true,
      perPageType: 3,
      maxPages: 5,
    });
    expect(sample.map((item) => item.pageType)).toEqual([
      'HOME',
      'PRODUCT',
      'COLLECTION',
      'CART',
      'SEARCH',
    ]);
    const unnamed = [page('/', 'HOME', 0), page('/products/x', 'PRODUCT', 1, '—')];
    expect(searchTermFrom(unnamed)).toBeNull();
    expect(
      sampleTemplates(unnamed, {
        origin: 'https://demo-store.com',
        shop: true,
        perPageType: 1,
        maxPages: 9,
      }).find((item) => item.pageType === 'SEARCH')?.url,
    ).toBe('https://demo-store.com/search');
  });

  it('expects no cart or search page on a site without a shop', () => {
    const website = [page('/', 'HOME', 0), page('/about', 'OTHER'), page('/contact', 'OTHER')];
    expect(hasShop(website, false)).toBe(false);
    expect(
      sampleTemplates(website, {
        origin: 'https://demo-store.com',
        shop: false,
        perPageType: 5,
        maxPages: 15,
      }).map((item) => item.pageType),
    ).toEqual(['HOME', 'OTHER', 'OTHER']);
    // The platform hosts one, its pages were found, or the crawl saw too little to say.
    expect(hasShop(website, true)).toBe(true);
    expect(hasShop(pages, false)).toBe(true);
    expect(hasShop([page('/', 'HOME', 0)], false)).toBe(true);
  });
});

describe('visual regression', () => {
  it('flags captures that changed beyond the tolerance against the baseline', () => {
    const changed = {
      ...capture(layout()),
      visual: { baselineCaptureId: 'base-1', baselineTestRunId: 'run-0', changedRatio: 0.034 },
    };
    const noise = {
      ...capture(layout()),
      visual: { baselineCaptureId: 'base-2', baselineTestRunId: 'run-0', changedRatio: 0.004 },
    };
    const first = capture(layout());
    const result = run(U.visualChange, input(changed, noise, first));
    expect(result.execution?.applicable).toBe(2);
    expect(result.findings).toMatchObject([
      { entityKey: `${changed.pageUrl} @desktop`, detail: '3.4% of pixels changed (tolerance 1%)' },
    ]);
    expect(result.findings[0]?.evidence[0]).toMatchObject({
      kind: 'visual_diff',
      baselineCaptureId: 'base-1',
      changedRatio: 0.034,
    });
    expect(run(U.visualChange, input(changed), { maxChangedPercent: 5 }).findings).toEqual([]);
  });

  it('carries the AI reading of the change as advisory evidence, leaving the finding as is', () => {
    const visual = { baselineCaptureId: 'base-1', baselineTestRunId: 'run-0', changedRatio: 0.2 };
    const review = {
      summary: 'A sale banner was added above the header.',
      regions: [
        {
          ...box(0, 0, 1440, 120),
          change: 'A red banner now sits above the header.',
          verdict: 'LIKELY_INTENDED' as const,
          reason: 'It renders cleanly and pushes the page down evenly.',
        },
        {
          ...box(900, 640, 300, 80),
          change: 'The price overlaps the title.',
          verdict: 'LIKELY_DEFECT' as const,
          reason: 'Two lines of text are drawn over each other.',
        },
      ],
      model: 'qwen3.7-flash',
      reviewedAt: '2026-12-14T10:00:00Z',
    };
    const plain = run(U.visualChange, input({ ...capture(layout()), visual }));
    const read = run(
      U.visualChange,
      input({ ...capture(layout()), visual: { ...visual, review } }),
    );
    expect(read.findings[0]).toMatchObject({
      severity: plain.findings[0]?.severity,
      detail: plain.findings[0]?.detail,
    });
    expect(read.findings[0]?.evidence[1]).toEqual({
      kind: 'list',
      label: 'AI reading (advisory · qwen3.7-flash)',
      items: [
        'A sale banner was added above the header.',
        'Region 1 — looks intended: A red banner now sits above the header. It renders cleanly and pushes the page down evenly.',
        'Region 2 — looks broken: The price overlaps the title. Two lines of text are drawn over each other.',
      ],
    });
  });
});
