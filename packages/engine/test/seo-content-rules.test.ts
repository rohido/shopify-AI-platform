import type { ContentBlock } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { runRules, SEO_RULES, seoFacts } from '../src/index.js';
import * as C from '../src/rules/seo/content-rules.js';
import { hamming } from '../src/rules/seo/content-rules.js';
import { input, page, run } from './builders.js';

const block = (hash: string, simhash: string, words: number): ContentBlock => [
  hash,
  simhash,
  words,
];
// Theme sections every product page repeats.
const SHIPPING = block('b0000001', '1234567812345678', 40);
const RELATED = block('b0000002', '8765432187654321', 20);
const product = (path: string, ...own: ContentBlock[]) =>
  page(path, { pageType: 'PRODUCT' }, { contentBlocks: [SHIPPING, ...own, RELATED] });

const catalogue = () => [
  product('/products/linen', block('d0000001', 'aaaaaaaa55555555', 60)),
  // Same copy with the product name swapped: 9 of 64 bits differ.
  product('/products/hemp', block('d0000002', 'aaaaab5555555555', 60)),
  product('/products/wool', block('d0000003', '0f0f0f0ff0f0f0f0', 60)),
  product('/products/wool-copy', block('d0000003', '0f0f0f0ff0f0f0f0', 60)),
  product('/products/sock', block('d0000005', 'ffff0000ffff0000', 10)),
];

describe('content rules (P7-03)', () => {
  it('removes template boilerplate before comparing pages', () => {
    const texts = C.pageTexts(input({ pages: catalogue() }));
    expect(
      texts.map((text) => [
        text.url.replace(/^.*\/products\//, ''),
        text.uniqueWords,
        text.totalWords,
      ]),
    ).toEqual([
      ['linen', 60, 120],
      ['hemp', 60, 120],
      ['wool', 60, 120],
      ['wool-copy', 60, 120],
      ['sock', 10, 70],
    ]);
    expect(hamming(texts[0]?.simhash ?? [0, 0], texts[1]?.simhash ?? [0, 0])).toBe(9);
  });

  it('clusters pages with identical own text', () => {
    const result = run(C.duplicateContent, input({ pages: catalogue() }));
    expect(result.execution.applicable).toBe(4);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      title: '2 pages share the same text',
      detail: '60 words of own text on each',
      evidence: [
        {
          items: [
            expect.stringContaining('/products/wool'),
            expect.stringContaining('/products/wool-copy'),
          ],
        },
      ],
    });
  });

  it('clusters near-duplicates within the configured distance, never exact copies', () => {
    const result = run(C.nearDuplicateContent, input({ pages: catalogue() }));
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      title: '2 pages have nearly the same text',
      detail: 'About 90% similar or more',
      evidence: [
        {
          items: [
            expect.stringContaining('/products/hemp'),
            expect.stringContaining('/products/linen'),
          ],
        },
      ],
    });
    expect(
      run(C.nearDuplicateContent, input({ pages: catalogue() }), { maxDistance: 8 }).findings,
    ).toEqual([]);
  });

  it('flags pages with little own text, per template', () => {
    const result = run(C.thinContent, input({ pages: catalogue() }));
    expect(
      result.findings.map((finding) => [
        finding.entityKey.replace(/^.*\/products\//, ''),
        finding.detail,
      ]),
    ).toEqual([['sock', '10 words of its own (minimum 50)']]);
    expect(result.findings[0]?.evidence[1]).toMatchObject({
      value: '10 own words; 60 more repeated from the template',
    });
    expect(
      run(C.thinContent, input({ pages: catalogue() }), { productMinWords: 0 }).execution
        .applicable,
    ).toBe(0);
  });

  it('keeps small templates intact and skips pages captured before fingerprints existed', () => {
    const about = page(
      '/pages/about',
      { pageType: 'PAGE' },
      { contentBlocks: [SHIPPING, block('p1', 'aaaa0000aaaa0000', 120)] },
    );
    const faq = page(
      '/pages/faq',
      { pageType: 'PAGE' },
      { contentBlocks: [SHIPPING, block('p1', 'aaaa0000aaaa0000', 120)] },
    );
    const old = page('/pages/old', { pageType: 'PAGE' });
    const texts = C.pageTexts(input({ pages: [about, faq, old] }));
    // Two pages are too few to call anything boilerplate, and the old snapshot is not judged.
    expect(texts.map((text) => text.uniqueWords)).toEqual([160, 160]);
    expect(run(C.duplicateContent, input({ pages: [about, faq, old] })).findings).toHaveLength(1);
  });
});

describe('content facts (P7-03)', () => {
  it('summarize own text per template and the clusters found', () => {
    const data = input({ pages: catalogue() });
    expect(seoFacts(data, 0, runRules(SEO_RULES, data)).content).toEqual({
      templates: [{ pageType: 'PRODUCT', pages: 5, medianOwnWords: 60, thin: 1 }],
      duplicateClusters: 1,
      nearDuplicateClusters: 1,
    });
    expect(seoFacts(input(), 0).content).toBeUndefined();
  });
});

describe('near-duplicate clusters (P7-03)', () => {
  // A–B 10 bits, B–C 12, A–C 14: a chain within the default 12, not one cluster.
  const FP_A = '0000000000000000';
  const FP_B = '000003ff00000000';
  const FP_C = '0003fff000000000';

  it('do not chain similar-to-similar pages into one cluster', () => {
    // Own text only: three pages are too few to infer template boilerplate.
    const bare = (path: string, sim: string) =>
      page(path, { pageType: 'PRODUCT' }, { contentBlocks: [block(path, sim, 60)] });
    const a = bare('/products/a', FP_A);
    const b = bare('/products/b', FP_B);
    const c = bare('/products/c', FP_C);
    const texts = C_texts([a, b, c]);
    const distance = (x: number, y: number) =>
      hamming(texts[x]?.simhash ?? [0, 0], texts[y]?.simhash ?? [0, 0]);
    expect(distance(0, 1)).toBeLessThanOrEqual(12);
    expect(distance(0, 2)).toBeGreaterThan(12);
    const findings = run(C.nearDuplicateContent, input({ pages: [a, b, c] })).findings;
    // Closest pair first: {a, b} forms; c is within reach of b but not of a, so it stays out.
    expect(findings).toHaveLength(1);
    expect((findings[0]?.evidence[0] as { items?: string[] } | undefined)?.items).toEqual([
      expect.stringContaining('/products/a'),
      expect.stringContaining('/products/b'),
    ]);
  });

  it('compare pages of the same template only', () => {
    const listing = page(
      '/collections/linen',
      { pageType: 'COLLECTION' },
      { contentBlocks: [block('f1', FP_A, 60)] },
    );
    const item = page(
      '/products/linen',
      { pageType: 'PRODUCT' },
      { contentBlocks: [block('f2', FP_B, 60)] },
    );
    expect(run(C.nearDuplicateContent, input({ pages: [listing, item] })).findings).toEqual([]);
  });
});

const C_texts = (pages: ReturnType<typeof page>[]) => C.pageTexts(input({ pages }));
