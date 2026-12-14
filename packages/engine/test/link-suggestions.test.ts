import type { RuleOverrides } from '@qa/core';
import { describe, expect, it } from 'vitest';
import {
  type CatalogRecord,
  type LinkSource,
  type LinkTarget,
  linkCandidates,
  linkRankingRequest,
  linkTargetOptions,
  linkTargets,
  type StorefrontAuditInput,
  sourceLinksTo,
  verifiedLinkPicks,
} from '../src/index.js';
import { ORIGIN } from './builders.js';

const url = (path: string) => new URL(path, ORIGIN).href;

function record(
  kind: CatalogRecord['kind'],
  handle: string,
  title: string,
  overrides: Partial<CatalogRecord> = {},
): CatalogRecord {
  return {
    kind,
    externalId: `${kind}-${handle}`,
    storefrontId: handle,
    title,
    handle,
    blogHandle: kind === 'ARTICLE' ? 'journal' : null,
    hiddenBecause: null,
    listed: true,
    adminUrl: null,
    liveProducts: null,
    purchasableProducts: null,
    ...overrides,
  };
}

const shirt = record('PRODUCT', 'linen-shirt', 'Linen Shirt');
const mug = record('PRODUCT', 'stoneware-mug', 'Stoneware Mug');
const draft = record('PRODUCT', 'secret-jacket', 'Secret Jacket', { hiddenBecause: 'Draft' });
const care = record('ARTICLE', 'linen-care', 'How to care for linen');

const storefront = (pages: StorefrontAuditInput['pages']): StorefrontAuditInput => ({
  origin: ORIGIN,
  siteHosts: [new URL(ORIGIN).hostname],
  crawlComplete: true,
  source: 'Store admin API',
  records: [shirt, mug, draft, care],
  pages,
  menus: [],
});

const crawled = (path: string, links: string[]) => ({
  url: url(path),
  finalUrl: null,
  status: 200,
  resource: null,
  links: links.map((link) => ({ url: url(link), text: link })),
});
const home = (links: string[]) => crawled('/', links);

const source = (overrides: Partial<LinkSource>): LinkSource => ({
  kind: 'ARTICLE',
  externalId: 'ARTICLE-linen-care',
  title: 'How to care for linen',
  path: '/blogs/journal/linen-care',
  text: 'Linen gets softer with every wash. Wash your linen shirt at 40 °C and hang it to dry.',
  links: [],
  ...overrides,
});

describe('internal-linking suggestions (P12-03)', () => {
  it('targets live records no page links to, never drafts, and nothing without a full crawl', () => {
    const data = storefront([home(['/products/stoneware-mug', '/blogs/journal/linen-care'])]);
    const options = linkTargetOptions();
    expect(options).toEqual({ orphans: true, maxClicks: 3 });
    expect(linkTargets(data, options)).toEqual([
      {
        kind: 'PRODUCT',
        externalId: 'PRODUCT-linen-shirt',
        title: 'Linen Shirt',
        path: '/products/linen-shirt',
        reason: 'ORPHAN',
      },
    ]);
    expect(linkTargets({ ...data, crawlComplete: false }, options)).toEqual([]);
    expect(linkTargets(data, { ...options, orphans: false })).toEqual([]);
  });

  it('targets products buried deeper than the project’s click depth, as its rules say', () => {
    // Home → a → b → c → the shirt: four clicks.
    const data = storefront([
      home(['/pages/a', '/products/stoneware-mug', '/blogs/journal/linen-care']),
      crawled('/pages/a', ['/pages/b']),
      crawled('/pages/b', ['/pages/c']),
      crawled('/pages/c', ['/products/linen-shirt']),
    ]);
    const deep = (overrides: RuleOverrides) =>
      linkTargets(data, linkTargetOptions(overrides)).map((target) => target.reason);
    expect(deep({})).toEqual(['DEEP']);
    expect(deep({ 'content.linking.deep': { options: { maxClicks: 4 } } })).toEqual([]);
    // Options the rule refuses fall back to its default, like the rule itself.
    expect(deep({ 'content.linking.deep': { options: { maxClicks: 50 } } })).toEqual(['DEEP']);
    expect(deep({ 'content.linking.deep': { enabled: false } })).toEqual([]);
    expect(linkTargetOptions({ 'content.linking.orphan': { enabled: false } })).toEqual({
      orphans: false,
      maxClicks: 3,
    });
  });

  it('finds texts that mention a target, skipping the target itself and texts that link to it', () => {
    const [target] = linkTargets(storefront([home(['/products/stoneware-mug'])]), {
      orphans: true,
      maxClicks: 3,
    });
    if (!target) {
      throw new Error('no target');
    }
    const sources = [
      source({}),
      source({ externalId: 'PAGE-about', kind: 'PAGE', title: 'About', text: 'We sell mugs.' }),
      source({
        externalId: 'PAGE-guide',
        kind: 'PAGE',
        title: 'Style guide',
        text: 'Pair a linen shirt with chinos.',
        links: ['/products/linen-shirt'],
      }),
      source({
        externalId: 'PAGE-lookbook',
        kind: 'PAGE',
        title: 'Lookbook',
        text: 'Our linen shirt in the summer light.',
        links: [url('/collections/summer/products/linen-shirt?variant=1')],
      }),
      source({ externalId: 'PRODUCT-linen-shirt', kind: 'PRODUCT', text: 'Linen shirt, soft.' }),
    ];
    const candidates = linkCandidates([target], sources, { targets: 10, perTarget: 4, total: 10 });
    expect(candidates).toEqual([
      {
        id: 'c1',
        source: {
          kind: 'ARTICLE',
          externalId: 'ARTICLE-linen-care',
          title: 'How to care for linen',
          path: '/blogs/journal/linen-care',
        },
        target,
        excerpt:
          'Linen gets softer with every wash. Wash your linen shirt at 40 °C and hang it to dry.',
      },
    ]);
    expect(linkRankingRequest(candidates).input).toBe(
      [
        'Product "Linen Shirt" (/products/linen-shirt) — no page links to it',
        '- c1: Article "How to care for linen" (/blogs/journal/linen-care): "Linen gets softer with every wash. Wash your linen shirt at 40 °C and hang it to dry."',
      ].join('\n'),
    );
  });

  it('needs every word of a short title, counts numbers and ranks whole titles first', () => {
    const target = (kind: LinkTarget['kind'], title: string, path: string): LinkTarget => ({
      kind,
      externalId: `${kind}-${path}`,
      title,
      path,
      reason: 'ORPHAN',
    });
    const tee = target('PRODUCT', 'Tee 2', '/products/tee-2');
    const cotton = target('COLLECTION', 'Organic Cotton', '/collections/organic-cotton');
    const text = (externalId: string, body: string) =>
      source({ externalId, title: externalId, text: body });
    const sources = [
      text('A', 'Our cotton comes from organic farms.'),
      text('B', 'Every piece is organic cotton, grown without pesticides.'),
      text('C', 'Cotton is soft.'),
      text('D', 'The tee 3 is back.'),
      text('E', 'Size 2 of the tee sold out.'),
    ];
    const found = (options: Partial<Parameters<typeof linkCandidates>[2]> = {}) =>
      linkCandidates([tee, cotton], sources, {
        targets: 10,
        perTarget: 4,
        total: 10,
        ...options,
      }).map((candidate) => `${candidate.target.title}: ${candidate.source.externalId}`);
    expect(found()).toEqual(['Tee 2: E', 'Organic Cotton: B', 'Organic Cotton: A']);
    // Earlier targets come first when the request has room for fewer.
    expect(found({ targets: 1 })).toEqual(['Tee 2: E']);
    expect(found({ total: 2 })).toEqual(['Tee 2: E', 'Organic Cotton: B']);
    // Pairs the merchant already decided on stay out.
    expect(found({ skip: (entry) => entry.externalId === 'B' })).toEqual([
      'Tee 2: E',
      'Organic Cotton: A',
    ]);
  });

  it('recognises a link to a record however the text writes it', () => {
    const path = '/products/linen-shirt';
    const linksTo = (...links: string[]) => sourceLinksTo({ links }, path);
    expect(linksTo(path)).toBe(true);
    expect(linksTo(url('/en/products/linen-shirt/'))).toBe(true);
    expect(linksTo(`//${new URL(ORIGIN).host}/collections/summer${path}#reviews`)).toBe(true);
    expect(linksTo(`${path}?variant=1`)).toBe(true);
    expect(sourceLinksTo({ links: ['/products/%C3%A9t%C3%A9'] }, '/products/été')).toBe(true);
    expect(linksTo(`${path}-2`, 'products/linen-shirt', 'tel:5550100', '#top')).toBe(false);
  });

  it('keeps picks of known candidates whose anchor stands in the passage, once each', () => {
    const [target] = linkTargets(storefront([home([])]), { orphans: true, maxClicks: 3 });
    if (!target) {
      throw new Error('no target');
    }
    const candidates = linkCandidates([target], [source({})], {
      targets: 10,
      perTarget: 4,
      total: 10,
    });
    const picks = verifiedLinkPicks(candidates, {
      links: [
        { candidateId: 'c1', anchorText: 'your linen shirt', reason: 'Readers caring for linen' },
        { candidateId: 'c1', anchorText: 'linen shirt', reason: 'Again' },
        { candidateId: 'c2', anchorText: 'linen', reason: 'Unknown candidate' },
        { candidateId: 'c1', anchorText: 'silk scarf', reason: 'Not in the text' },
      ],
    });
    expect(picks.map((pick) => [pick.candidate.id, pick.anchorText])).toEqual([
      ['c1', 'your linen shirt'],
    ]);
  });
});
