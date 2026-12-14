import type { CatalogKind, RuleOverrides } from '@qa/core';
import { z } from 'zod';
import { analyse } from '../storefront/analysis.js';
import {
  browsable,
  deepRecords,
  deepRecordsOptions,
  orphanRecords,
  recordPath,
} from '../storefront/rules.js';
import type { StorefrontAuditInput } from '../storefront/types.js';
import type { Rule } from '../types.js';

/**
 * Internal-linking suggestions (PLAN P12-03, D-069): records that need links (nothing links to
 * them, or they sit too many clicks deep) are matched locally against the store's own published
 * texts that mention them; the model only ranks those candidates and picks the words to link,
 * which must stand in the text. Nothing is written to the store: the merchant accepts or dismisses.
 */

export interface LinkTarget {
  kind: CatalogKind;
  externalId: string;
  title: string;
  path: string;
  /** ORPHAN: no page links to it; DEEP: more clicks from the home page than shoppers make. */
  reason: 'ORPHAN' | 'DEEP';
}

/** A published text of the store a link could be added to. */
export interface LinkSource {
  kind: CatalogKind;
  externalId: string;
  title: string;
  path: string;
  /** Visible text. */
  text: string;
  /** Where its links already go (as written in its markup). */
  links: string[];
}

export interface LinkCandidate {
  id: string;
  source: Omit<LinkSource, 'text' | 'links'>;
  target: LinkTarget;
  /** The passage of the source that mentions the target. */
  excerpt: string;
}

const ORDER: readonly CatalogKind[] = ['PRODUCT', 'COLLECTION', 'PAGE', 'ARTICLE'];

export interface LinkTargetOptions {
  /** Whether records nothing links to need links. */
  orphans: boolean;
  /** Clicks from the home page beyond which records need links; null: depth doesn't matter. */
  maxClicks: number | null;
}

/**
 * What the project's storefront rules flag, so suggestions follow its settings: a disabled
 * orphan or deep-records rule means no suggestions for that reason, and the deep rule's tuned
 * click depth applies.
 */
export function linkTargetOptions(overrides: RuleOverrides = {}): LinkTargetOptions {
  const enabled = (rule: Rule<StorefrontAuditInput>) =>
    overrides[rule.id]?.enabled ?? rule.defaultEnabled ?? true;
  const tuned = deepRecordsOptions.safeParse(overrides[deepRecords.id]?.options ?? {});
  return {
    orphans: enabled(orphanRecords),
    maxClicks: enabled(deepRecords)
      ? (tuned.success ? tuned.data : deepRecordsOptions.parse({})).maxClicks
      : null,
  };
}

/**
 * Records that need internal links, in the order they deserve a suggestion: orphans (products
 * first), then products and collections too many clicks deep. Only a complete crawl can tell.
 */
export function linkTargets(input: StorefrontAuditInput, options: LinkTargetOptions): LinkTarget[] {
  if (!input.crawlComplete || input.pages.length === 0) {
    return [];
  }
  const { links } = analyse(input);
  const live = input.records.filter(browsable);
  const target = (record: (typeof live)[number], reason: LinkTarget['reason']): LinkTarget => ({
    kind: record.kind,
    externalId: record.externalId,
    title: record.title,
    path: recordPath(record),
    reason,
  });
  const { maxClicks } = options;
  const orphans = options.orphans
    ? live
        .filter((record) => (links.inbound.get(record.externalId) ?? 0) === 0)
        .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
        .map((record) => target(record, 'ORPHAN'))
    : [];
  const deep =
    maxClicks === null
      ? []
      : live
          .filter((record) => {
            const clicks = links.clicks.get(record.externalId) ?? null;
            return (
              (record.kind === 'PRODUCT' || record.kind === 'COLLECTION') &&
              (links.inbound.get(record.externalId) ?? 0) > 0 &&
              (clicks === null || clicks > maxClicks)
            );
          })
          .map((record) => target(record, 'DEEP'));
  return [...orphans, ...deep];
}

/** Words that say nothing about what a page is about. */
const STOP_WORDS = new Set(
  'the and for with from your you our are was were this that these those into onto over under about have has had not but all any can will just more most very each other than then them they their there here what when where which while who whom why how its it’s also only such both same some few new best buy sale shop store item items product products collection collections page pages blog article'.split(
    ' ',
  ),
);

/** Lower-case words of three letters or more and numbers, without words that say nothing. */
const tokensOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (word) => (word.length >= 3 || /^\p{N}+$/u.test(word)) && !STOP_WORDS.has(word),
  );

/** Characters with a meaning in a pattern (unicode patterns refuse escaping any other). */
const PATTERN_SYNTAX = /[\\^$.*+?()[\]{}|/]/g;

/** Where `phrase` first stands as whole words in the lower-case `text`, or -1. */
const wordsAt = (text: string, phrase: string): number =>
  text.search(
    new RegExp(
      `(?<![\\p{L}\\p{N}])${phrase.replace(PATTERN_SYNTAX, '\\$&')}(?![\\p{L}\\p{N}])`,
      'u',
    ),
  );

const EXCERPT_RADIUS = 90;

/** The passage around position `at`, cut at word boundaries. */
function excerptAt(text: string, at: number): string {
  const start = Math.max(0, text.lastIndexOf(' ', Math.max(0, at - EXCERPT_RADIUS)) + 1);
  const endSpace = text.indexOf(' ', Math.min(text.length, at + EXCERPT_RADIUS));
  const end = endSpace === -1 ? text.length : endSpace;
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

const decoded = (path: string): string => {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
};

/** The path an href points to when written absolute or from the root; null for anything else. */
function hrefPath(href: string): string | null {
  const value = href.trim();
  if (/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(value)) {
    try {
      // A protocol-relative link borrows a scheme only to be parsed.
      return decoded(new URL(value.startsWith('//') ? `https:${value}` : value).pathname);
    } catch {
      return null;
    }
  }
  return value.startsWith('/') ? decoded(value.split(/[?#]/)[0] ?? '') : null;
}

/** Whether the text links to the record's path already, also under a locale or collection prefix. */
export function sourceLinksTo(source: Pick<LinkSource, 'links'>, path: string): boolean {
  const wanted = path.toLowerCase();
  return source.links.some((href) => {
    const linked = hrefPath(href)?.toLowerCase().replace(/\/$/, '');
    return linked !== undefined && (linked === wanted || linked.endsWith(wanted));
  });
}

/**
 * Places in the store's texts that mention a target, best first: texts with the target's whole
 * title, then by its title words found (rarer words count more; a title of one or two words needs
 * all of them, a longer one at least half). The target itself, texts already linking to it and
 * pairs `skip` names are no candidates. Stops after `targets` targets with candidates or `total`
 * candidates, so targets earlier in the list come first.
 */
export function linkCandidates(
  targets: readonly LinkTarget[],
  sources: readonly LinkSource[],
  options: {
    targets: number;
    perTarget: number;
    total: number;
    skip?: (source: LinkSource, target: LinkTarget) => boolean;
  },
): LinkCandidate[] {
  // The texts each word stands in, so a target only visits texts that share its words.
  const postings = new Map<string, number[]>();
  sources.forEach((source, index) => {
    for (const token of new Set(tokensOf(source.text))) {
      const list = postings.get(token);
      if (list) {
        list.push(index);
      } else {
        postings.set(token, [index]);
      }
    }
  });
  const weight = (token: string) =>
    Math.log(1 + sources.length / (postings.get(token)?.length ?? 1));
  const candidates: LinkCandidate[] = [];
  let covered = 0;
  for (const target of targets) {
    const room = Math.min(options.perTarget, options.total - candidates.length);
    if (covered >= options.targets || room <= 0) {
      break;
    }
    const wanted = [...new Set(tokensOf(target.title))];
    const needed = wanted.length <= 2 ? wanted.length : Math.ceil(wanted.length / 2);
    if (needed === 0) {
      continue;
    }
    const found = new Map<number, string[]>();
    for (const token of wanted) {
      for (const index of postings.get(token) ?? []) {
        found.set(index, [...(found.get(index) ?? []), token]);
      }
    }
    const title = target.title.toLowerCase().replace(/\s+/g, ' ').trim();
    const scored = [...found].flatMap(([index, words]) => {
      const source = sources[index];
      if (
        !source ||
        words.length < needed ||
        source.externalId === target.externalId ||
        sourceLinksTo(source, target.path) ||
        options.skip?.(source, target)
      ) {
        return [];
      }
      const text = source.text.toLowerCase();
      const titleAt = wordsAt(text, title);
      const rarest = [...words].sort((a, b) => weight(b) - weight(a))[0] ?? '';
      return [
        {
          source,
          whole: titleAt !== -1,
          score: words.reduce((sum, word) => sum + weight(word), 0),
          at: titleAt !== -1 ? titleAt : Math.max(0, wordsAt(text, rarest)),
        },
      ];
    });
    const best = scored
      .sort((a, b) => Number(b.whole) - Number(a.whole) || b.score - a.score)
      .slice(0, room);
    if (best.length > 0) {
      covered += 1;
    }
    for (const { source, at } of best) {
      candidates.push({
        id: `c${candidates.length + 1}`,
        source: {
          kind: source.kind,
          externalId: source.externalId,
          title: source.title,
          path: source.path,
        },
        target,
        excerpt: excerptAt(source.text, at),
      });
    }
  }
  return candidates;
}

export const linkRankingAnswer = z.object({
  links: z
    .array(
      z.object({
        candidateId: z.string().max(20),
        /** The exact words of the excerpt to turn into the link. */
        anchorText: z.string().max(80),
        reason: z.string().max(200),
      }),
    )
    .max(40),
});
export type LinkRankingAnswer = z.infer<typeof linkRankingAnswer>;

/** Stable across requests, so the provider's prefix cache applies (D-063). */
export const LINK_RANKING_INSTRUCTIONS = `You help an online store link its own pages together.
You get pages that need more links from the rest of the store, each with candidate places in the store's own texts that mention it: a candidate id, the text it is in, and the passage.
Pick only the candidates where a link would naturally help a reader of that text go on to the page. For each pick give anchorText — two to six words copied exactly from the passage that should become the link — and reason, one short sentence on why a reader would follow it.
Skip candidates where the mention is accidental or the link would feel forced. Use only the candidate ids you were given.`;

const KIND_WORD: Record<CatalogKind, string> = {
  PRODUCT: 'Product',
  COLLECTION: 'Collection',
  PAGE: 'Page',
  ARTICLE: 'Article',
};

export function linkRankingInput(candidates: readonly LinkCandidate[]): string {
  const byTarget = new Map<string, LinkCandidate[]>();
  for (const candidate of candidates) {
    byTarget.set(candidate.target.externalId, [
      ...(byTarget.get(candidate.target.externalId) ?? []),
      candidate,
    ]);
  }
  return [...byTarget.values()]
    .flatMap((group) => {
      const target = group[0]?.target;
      if (!target) {
        return [];
      }
      return [
        `${KIND_WORD[target.kind]} "${target.title}" (${target.path}) — ${target.reason === 'ORPHAN' ? 'no page links to it' : 'buried deep in the site'}`,
        ...group.map(
          (candidate) =>
            `- ${candidate.id}: ${KIND_WORD[candidate.source.kind]} "${candidate.source.title}" (${candidate.source.path}): "${candidate.excerpt}"`,
        ),
      ];
    })
    .join('\n');
}

export function linkRankingRequest(candidates: readonly LinkCandidate[]) {
  return {
    instructions: LINK_RANKING_INSTRUCTIONS,
    input: linkRankingInput(candidates),
    schema: linkRankingAnswer,
    schemaName: 'link_suggestions',
    temperature: 0,
  };
}

const normalized = (text: string) =>
  text.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();

/** Picks of known candidates whose anchor text stands in the passage, once per candidate. */
export function verifiedLinkPicks(
  candidates: readonly LinkCandidate[],
  answer: LinkRankingAnswer,
): { candidate: LinkCandidate; anchorText: string; reason: string }[] {
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const seen = new Set<string>();
  return answer.links.flatMap((pick) => {
    const candidate = byId.get(pick.candidateId);
    const anchor = pick.anchorText.trim();
    if (
      !candidate ||
      seen.has(pick.candidateId) ||
      anchor === '' ||
      !normalized(candidate.excerpt).includes(normalized(anchor))
    ) {
      return [];
    }
    seen.add(pick.candidateId);
    return [{ candidate, anchorText: anchor, reason: pick.reason }];
  });
}
