import {
  DESIGNED_PAGE_TYPES,
  type DesignedPageType,
  type DesignSuggestionDto,
  type NamedViewport,
} from '@qa/core';

/** What a suggestion goes by: a frame's name, where it lies in its file, and its size. */
export interface SuggestibleFrame {
  id: string;
  name: string;
  page: string;
  section: string | null;
  width: number;
  height: number;
}

/** Words designers name screens with, the most specific kind first ("product list" is a collection). */
const PAGE_WORDS: [DesignedPageType, RegExp][] = [
  ['HOME', /\b(home ?page|home|landing|start ?page|front ?page)\b/],
  ['COLLECTION_LIST', /\b(collections? (list|overview)|all collections|collections|categories)\b/],
  [
    'COLLECTION',
    /\b(collection|category|plp|catalog(ue)?|shop all|(product|category) (list|listing|grid))\b/,
  ],
  ['PRODUCT', /\b(product|products|pdp)\b/],
  ['CART', /\b(cart|basket|bag)\b/],
  ['SEARCH', /\bsearch\b/],
  ['ARTICLE', /\b(article|blog ?(post|detail|article)|post)\b/],
  ['BLOG', /\b(blogs?|journal|news|stories|magazine)\b/],
  ['POLICY', /\b(polic(y|ies)|terms|privacy|imprint|refunds?|returns)\b/],
  ['PAGE', /\b(about( us)?|contact( us)?|faqs?|content page|static page|page)\b/],
];
const DEVICE_WORDS: [device: 'phone' | 'tablet' | 'desktop', RegExp][] = [
  ['phone', /\b(mobile|phone|iphone|android|smartphone)\b/],
  ['tablet', /\b(tablet|ipad)\b/],
  ['desktop', /\b(desktop|laptop|web|large)\b/],
];
/** Parts of screens, drafts and leftovers: named like pages, but not one. */
const NOT_A_SCREEN =
  /\b(archived?|old|deprecated|draft|wip|components?|cards?|icons?|modal|pop ?up|drawer|menu|header|footer|hover|states?|variants?|cover|thumbnail|playground|moodboard|styles?)\b/;

/** A frame this much wider or narrower than a screen was drawn for another one. */
const MAX_WIDTH_RATIO = 1.5;
/** A screen shows at least this share of the first view; anything flatter is a part of one. */
const MIN_HEIGHT_SHARE = 0.6;

/** "Home_page–Desktop/v2" → "home page desktop v2". */
const wordsOf = (name: string): string =>
  name
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const firstMatch = <T>(words: string, table: readonly (readonly [T, RegExp])[]): T | null =>
  table.find(([, pattern]) => pattern.test(words))?.[0] ?? null;

const deviceOf = (width: number) => (width < 600 ? 'phone' : width < 1025 ? 'tablet' : 'desktop');

interface Candidate extends DesignSuggestionDto {
  score: number;
  height: number;
}

function candidateOf(
  frame: SuggestibleFrame,
  viewports: readonly NamedViewport[],
): Candidate | null {
  const own = wordsOf(frame.name);
  const around = [frame.section, frame.page].map((name) => wordsOf(name ?? ''));
  if ([own, ...around].some((words) => NOT_A_SCREEN.test(words))) {
    return null;
  }
  const named = firstMatch(own, PAGE_WORDS);
  // "Desktop" and "Mobile" inside a section or on a page called "Home".
  const pageType = named ?? around.map((words) => firstMatch(words, PAGE_WORDS)).find(Boolean);
  if (!pageType) {
    return null;
  }
  const device = firstMatch([own, ...around].join(' '), DEVICE_WORDS);
  const ratioTo = (viewport: NamedViewport) =>
    Math.max(frame.width / viewport.width, viewport.width / frame.width);
  const [viewport] = viewports
    .filter((each) => ratioTo(each) <= MAX_WIDTH_RATIO)
    .sort((a, b) => ratioTo(a) - ratioTo(b));
  if (!viewport || frame.height < viewport.height * MIN_HEIGHT_SHARE) {
    return null;
  }
  return {
    pageType,
    viewport: viewport.name,
    frameId: frame.id,
    height: frame.height,
    score:
      (named ? 2 : 1) +
      (device === null ? 0 : device === deviceOf(viewport.width) ? 1 : -1) +
      // The exact width beats a near one.
      (2 - ratioTo(viewport)),
  };
}

/**
 * Guesses which frame shows which kind of page at which screen size (P10-02), from its name, its
 * surroundings in the file and its width. One frame per place, the likeliest first; among equals the
 * tallest, which shows the most of the page.
 */
export function suggestDesignReferences(
  frames: readonly SuggestibleFrame[],
  viewports: readonly NamedViewport[],
): DesignSuggestionDto[] {
  const candidates = frames
    .flatMap((frame) => candidateOf(frame, viewports) ?? [])
    .sort((a, b) => b.score - a.score || b.height - a.height || a.frameId.localeCompare(b.frameId));
  const taken = new Map<string, DesignSuggestionDto>();
  for (const { pageType, viewport, frameId } of candidates) {
    const place = `${pageType} ${viewport}`;
    if (!taken.has(place)) {
      taken.set(place, { pageType, viewport, frameId });
    }
  }
  const order = (type: DesignedPageType) => DESIGNED_PAGE_TYPES.indexOf(type);
  const column = (name: string) => viewports.findIndex((viewport) => viewport.name === name);
  return [...taken.values()].sort(
    (a, b) => order(a.pageType) - order(b.pageType) || column(a.viewport) - column(b.viewport),
  );
}
