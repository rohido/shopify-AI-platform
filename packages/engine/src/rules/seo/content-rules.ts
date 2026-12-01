import { type ContentBlock, evidenceList, type PageType } from '@qa/core';
import { z } from 'zod';
import type { AuditPage, CrawlAuditInput, Finding } from '../../types.js';
import { defineRule } from '../../types.js';
import {
  documents,
  documentUrl,
  groupBy,
  isContentPage,
  isIndexablePage,
  shortHash,
} from '../helpers.js';

/**
 * Duplicate, near-duplicate and thin content (P7-03), judged on each page's own text: main-text
 * blocks repeated across most pages of a template (or of the site) are theme boilerplate and are
 * removed first, so a product's description — not its "shipping & returns" section — decides.
 */

const seo = { module: 'SEO', category: 'SEO' } as const;

/** A block on at least this share of a group's pages is boilerplate. */
const BOILERPLATE_SHARE = 0.5;
/** Boilerplate is only inferred from groups this large. */
const MIN_TEMPLATE_PAGES = 4;
const MIN_SITE_PAGES = 6;
/** Below this, texts are too short to compare meaningfully. */
const MIN_COMPARABLE_WORDS = 30;

export interface PageText {
  page: AuditPage;
  url: string;
  pageType: PageType;
  totalWords: number;
  uniqueWords: number;
  /** Exact identity of the page's own text (empty when it has none). */
  textKey: string;
  /** SimHash of the page's own text: majority of its blocks' fingerprints, weighted by words. */
  simhash: [hi: number, lo: number];
}

const lanes = (hex: string): [number, number] => [
  Number.parseInt(hex.slice(0, 8), 16) >>> 0,
  Number.parseInt(hex.slice(8, 16), 16) >>> 0,
];

function popcount(value: number): number {
  let x = value - ((value >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) & 0xff;
}

export const hamming = (a: [number, number], b: [number, number]): number =>
  popcount((a[0] ^ b[0]) >>> 0) + popcount((a[1] ^ b[1]) >>> 0);

function compose(blocks: readonly ContentBlock[]): [number, number] {
  const weights = new Array<number>(64).fill(0);
  for (const [, sim, words] of blocks) {
    const [hi, lo] = lanes(sim);
    for (let bit = 0; bit < 64; bit += 1) {
      const lane = bit < 32 ? hi : lo;
      weights[bit] = (weights[bit] ?? 0) + ((lane >>> (bit & 31)) & 1 ? words : -words);
    }
  }
  const result: [number, number] = [0, 0];
  for (let bit = 0; bit < 64; bit += 1) {
    if ((weights[bit] ?? 0) > 0) {
      const index = bit < 32 ? 0 : 1;
      result[index] = (result[index] | (1 << (bit & 31))) >>> 0;
    }
  }
  return result;
}

/** Block hashes on at least half of the pages of a large enough group. */
function boilerplateOf(pages: readonly AuditPage[], minPages: number): Set<string> {
  const shared = new Set<string>();
  if (pages.length < minPages) {
    return shared;
  }
  const counts = new Map<string, number>();
  for (const page of pages) {
    for (const hash of new Set((page.meta?.contentBlocks ?? []).map(([blockHash]) => blockHash))) {
      counts.set(hash, (counts.get(hash) ?? 0) + 1);
    }
  }
  for (const [hash, count] of counts) {
    if (count / pages.length >= BOILERPLATE_SHARE) {
      shared.add(hash);
    }
  }
  return shared;
}

const analysisCache = new WeakMap<CrawlAuditInput, PageText[]>();

/** Indexable content pages captured with fingerprints, reduced to their own text. */
export function pageTexts(input: CrawlAuditInput): PageText[] {
  const cached = analysisCache.get(input);
  if (cached) {
    return cached;
  }
  const pages = documents(input).filter(
    (page) =>
      isIndexablePage(page) && isContentPage(page) && Array.isArray(page.meta?.contentBlocks),
  );
  const site = boilerplateOf(pages, MIN_SITE_PAGES);
  const byTemplate = new Map(
    [...groupBy(pages, (page) => page.pageType)].map(([type, group]) => [
      type,
      boilerplateOf(group, MIN_TEMPLATE_PAGES),
    ]),
  );
  const texts = pages.map((page): PageText => {
    const blocks = page.meta?.contentBlocks ?? [];
    const template = byTemplate.get(page.pageType) ?? new Set<string>();
    const own = blocks.filter(([hash]) => !site.has(hash) && !template.has(hash));
    return {
      page,
      url: documentUrl(page),
      pageType: page.pageType,
      totalWords: blocks.reduce((sum, [, , words]) => sum + words, 0),
      uniqueWords: own.reduce((sum, [, , words]) => sum + words, 0),
      textKey: own.map(([hash]) => hash).join(''),
      simhash: compose(own),
    };
  });
  analysisCache.set(input, texts);
  return texts;
}

const comparable = (input: CrawlAuditInput): PageText[] =>
  pageTexts(input).filter((text) => text.uniqueWords >= MIN_COMPARABLE_WORDS);

export const duplicateContent = defineRule<CrawlAuditInput>({
  ...seo,
  id: 'seo.content.duplicate',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'GROUP',
  title: 'Pages repeat the same text',
  description:
    'Indexable pages whose own text (template sections removed) is identical compete with each other in search, and only one of them is usually shown.',
  recommendation:
    'Write distinct copy for each page, or point duplicates to one URL with a canonical tag or a redirect.',
  evaluate(input) {
    const texts = comparable(input);
    const groups = [...groupBy(texts, (text) => text.textKey)];
    const clusters = groups.filter(([, group]) => group.length > 1);
    return {
      applicable: texts.length,
      failed: clusters.reduce((sum, [, group]) => sum + group.length, 0),
      checked: groups.map(([key]) => `duplicate:${shortHash(key)}`),
      findings: clusters.map(([key, group]) => ({
        entityKey: `duplicate:${shortHash(key)}`,
        title: `${group.length} pages share the same text`,
        detail: `${group[0]?.uniqueWords ?? 0} words of own text on each`,
        evidence: [
          evidenceList(
            'Pages',
            group.map((text) => text.url),
          ),
        ],
      })),
    };
  },
});

/**
 * Estimated text similarity from SimHash distance: bits differ with probability θ/π for texts
 * at angle θ (Charikar), so similarity ≈ cos(π · d / 64).
 */
export const similarityOf = (distance: number): number => Math.cos((Math.PI * distance) / 64);

export const nearDuplicateContent = defineRule<CrawlAuditInput, { maxDistance: number }>({
  ...seo,
  id: 'seo.content.near_duplicate',
  severity: 'LOW',
  findingType: 'WARNING',
  scope: 'GROUP',
  title: 'Pages have nearly the same text',
  description:
    'Pages whose own text differs only slightly (for example product copy with the name swapped) look interchangeable to search engines.',
  recommendation:
    'Make each page’s copy specific — what differs, who it is for — or consolidate the pages.',
  options: z.object({
    /**
     * SimHash bits (of 64) two texts may differ in. 12 ≈ 80% similar: short product copy with a
     * couple of words swapped lands at 5–10 bits, unrelated copy at 25+.
     */
    maxDistance: z.number().int().min(0).max(20).default(12),
  }),
  evaluate(input, { maxDistance }) {
    const texts = comparable(input);
    // Pairs within the distance, same template only: a product and a collection listing it are not
    // duplicates of each other.
    const linked: { a: number; b: number; distance: number }[] = [];
    for (let i = 0; i < texts.length; i += 1) {
      for (let j = i + 1; j < texts.length; j += 1) {
        const a = texts[i];
        const b = texts[j];
        if (!a || !b || a.pageType !== b.pageType || a.textKey === b.textKey) {
          continue;
        }
        const distance = hamming(a.simhash, b.simhash);
        if (distance <= maxDistance) {
          linked.push({ a: i, b: j, distance });
        }
      }
    }
    // Complete linkage, closest pairs first: a cluster grows only when every member stays within
    // the distance of every other, so similar-to-similar chains don't snowball into one cluster.
    linked.sort((x, y) => x.distance - y.distance);
    const clusterOf = texts.map((_, index) => [index]);
    const close = (x: number, y: number): boolean => {
      const a = texts[x];
      const b = texts[y];
      return !!a && !!b && hamming(a.simhash, b.simhash) <= maxDistance;
    };
    for (const pair of linked) {
      const left = clusterOf[pair.a] ?? [];
      const right = clusterOf[pair.b] ?? [];
      if (left === right || !left.every((x) => right.every((y) => close(x, y)))) {
        continue;
      }
      const merged = [...left, ...right];
      for (const index of merged) {
        clusterOf[index] = merged;
      }
    }
    const clusters = [...new Set(clusterOf)]
      .filter((members) => members.length > 1)
      .map((members) => members.map((index) => texts[index]).filter((text) => text !== undefined));
    const findings: Finding[] = clusters.map((members) => {
      const urls = members.map((text) => text.url).sort();
      // The least similar pair in the cluster: every member is at least this close to all others.
      const farthest = Math.max(
        0,
        ...members.flatMap((a, i) =>
          members.slice(i + 1).map((b) => hamming(a.simhash, b.simhash)),
        ),
      );
      return {
        entityKey: `near-duplicate:${shortHash(urls[0] ?? '')}`,
        title: `${urls.length} pages have nearly the same text`,
        detail: `About ${Math.round(similarityOf(farthest) * 100)}% similar or more`,
        evidence: [evidenceList('Pages', urls)],
      };
    });
    return {
      applicable: texts.length,
      failed: clusters.reduce((sum, members) => sum + members.length, 0),
      checked: texts.map((text) => `near-duplicate:${shortHash(text.url)}`),
      findings,
    };
  },
});

const thinOptions = z.object({
  productMinWords: z.number().int().min(0).max(5000).default(50),
  /** Off by default: contact, brand and tool pages are short on purpose. */
  pageMinWords: z.number().int().min(0).max(5000).default(0),
  articleMinWords: z.number().int().min(0).max(5000).default(150),
  /** Collections often carry no copy on purpose; 0 turns a template's check off. */
  collectionMinWords: z.number().int().min(0).max(5000).default(0),
});
type ThinOptions = z.infer<typeof thinOptions>;

const minimumFor = (pageType: PageType, options: ThinOptions): number =>
  ({
    PRODUCT: options.productMinWords,
    PAGE: options.pageMinWords,
    ARTICLE: options.articleMinWords,
    COLLECTION: options.collectionMinWords,
  })[pageType as 'PRODUCT' | 'PAGE' | 'ARTICLE' | 'COLLECTION'] ?? 0;

export const thinContent = defineRule<CrawlAuditInput, ThinOptions>({
  ...seo,
  id: 'seo.content.thin',
  severity: 'LOW',
  findingType: 'WARNING',
  scope: 'PAGE',
  title: 'Page has little text of its own',
  description:
    'Measured on the live page after removing text the theme repeats on every page of the template. Pages with very little of their own text give search engines and shoppers little to go on.',
  recommendation:
    'Add specific copy: what the product is made of and for, sizing and care, or the page’s real content.',
  options: thinOptions,
  evaluate(input, options) {
    const judged = pageTexts(input).filter((text) => minimumFor(text.pageType, options) > 0);
    return {
      applicable: judged.length,
      checked: judged.map((text) => text.url),
      findings: judged.flatMap((text) => {
        const minimum = minimumFor(text.pageType, options);
        if (text.uniqueWords >= minimum) {
          return [];
        }
        const shared = text.totalWords - text.uniqueWords;
        return [
          {
            entityKey: text.url,
            pageUrl: text.url,
            detail: `${text.uniqueWords} words of its own (minimum ${minimum})`,
            evidence: [
              { kind: 'url' as const, label: 'Page', url: text.url },
              {
                kind: 'text' as const,
                label: 'Text',
                value: `${text.uniqueWords} own words; ${shared} more repeated from the template`,
              },
            ],
          },
        ];
      }),
    };
  },
});
