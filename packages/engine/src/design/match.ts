import type { DesignBox, PageType } from '@qa/core';
import { type Alignment, type Anchor, alignRows } from './alignment.js';
import { areaOf, centreX, centreY } from './boxes.js';
import { showsContent } from './pages.js';
import {
  type DesignSide,
  type DesignText,
  type PageSide,
  rowsOf,
  type ShownText,
} from './sides.js';
import { isPrice, similarity } from './words.js';

/** A text of the design and the one on the page that stands for it. */
export interface TextPair {
  design: DesignText;
  page: ShownText;
  /**
   * EXACT: the same words. SIMILAR: nearly the same. PART: other words with the same part to play,
   * like the page's title or its price.
   */
  by: 'EXACT' | 'SIMILAR' | 'PART';
}

export interface Matching {
  pairs: TextPair[];
  /** Texts of the design the page doesn't have. */
  missing: DesignText[];
  /** Texts of the page the design doesn't have; parts of longer texts are left out. */
  extra: ShownText[];
  alignment: Alignment;
}

/** Below this, two texts say different things. */
const MIN_SIMILARITY = 0.85;
const MIN_SIMILAR_LENGTH = 4;
/** A title and a price are looked for this far down (px). */
const TOP_OF_PAGE = 1_600;

/** Which texts of the page are still to be matched; a text and its parts go together. */
class Remaining {
  private readonly taken = new Set<number>();

  constructor(private readonly texts: readonly ShownText[]) {}

  take({ index, partOf }: ShownText): void {
    this.taken.add(index);
    if (partOf === null) {
      for (const part of this.texts) {
        if (part.partOf === index) {
          this.taken.add(part.index);
        }
      }
    } else {
      this.taken.add(partOf);
    }
  }

  list(parts: 'WHOLE' | 'PARTS'): ShownText[] {
    return this.texts.filter(
      ({ index, partOf }) => (partOf === null) === (parts === 'WHOLE') && !this.taken.has(index),
    );
  }
}

/** Matches a design's texts with a page's, the surest first. */
export function matchTexts(design: DesignSide, page: PageSide, pageType: PageType): Matching {
  const remaining = new Remaining(page.texts);
  const pairs: TextPair[] = [];
  let open = design.texts.filter(({ key }) => key !== '');

  const align = () =>
    alignRows(
      pairs
        .filter(({ by }) => by !== 'PART')
        .map(({ design: { box }, page: shown }): Anchor => ({ design: box, page: shown.box })),
      { design, page },
    );
  const pair = (text: DesignText, shown: ShownText, by: TextPair['by']) => {
    pairs.push({ design: text, page: shown, by });
    remaining.take(shown);
    open = open.filter((each) => each !== text);
  };
  /** Pairs same words, the nearest to where the design has them first. */
  const pairSameWords = (texts: readonly DesignText[], parts: 'WHOLE' | 'PARTS') => {
    const places = remaining.list(parts);
    const { place } = align();
    const candidates = texts
      .flatMap((text) => {
        const expected = place(text.box);
        return places
          .filter(({ key }) => key === text.key)
          .map((shown) => ({ text, shown, distance: distanceOf(expected, shown.box) }));
      })
      .sort((a, b) => a.distance - b.distance);
    const done = new Set<DesignText | ShownText>();
    for (const { text, shown } of candidates) {
      if (!done.has(text) && !done.has(shown)) {
        done.add(text).add(shown);
        pair(text, shown, 'EXACT');
      }
    }
  };

  // Words that occur once on either side say where things are; then those that repeat.
  const once = <T extends { key: string }>(texts: readonly T[]) => {
    const counts = new Map<string, number>();
    for (const { key } of texts) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return new Set([...counts].flatMap(([key, count]) => (count === 1 ? [key] : [])));
  };
  const onceOnPage = once(remaining.list('WHOLE'));
  const onceInDesign = once(open);
  pairSameWords(
    open.filter(({ key }) => onceInDesign.has(key) && onceOnPage.has(key)),
    'WHOLE',
  );
  pairSameWords(open, 'WHOLE');
  pairSameWords(open, 'PARTS');

  // One layer with a line per link, the way footers are often drawn.
  for (const text of open.filter(({ rows }) => rows.length > 1)) {
    const rows = rowsOf(text).filter(({ key }) => key !== '');
    const keys = new Set(
      [...remaining.list('WHOLE'), ...remaining.list('PARTS')].map((t) => t.key),
    );
    if (rows.filter(({ key }) => keys.has(key)).length * 2 >= rows.length) {
      open = open.flatMap((each) => (each === text ? rows : [each]));
      pairSameWords(rows, 'WHOLE');
      pairSameWords(
        rows.filter((row) => open.includes(row)),
        'PARTS',
      );
    }
  }

  const similar = open
    .filter(({ key, sample }) => !sample && key.length >= MIN_SIMILAR_LENGTH)
    .flatMap((text) =>
      remaining
        .list('WHOLE')
        .filter(({ key }) => Math.abs(key.length - text.key.length) <= text.key.length * 0.3)
        .map((shown) => ({ text, shown, score: similarity(text.key, shown.key) }))
        .filter(({ score }) => score >= MIN_SIMILARITY),
    )
    .sort((a, b) => b.score - a.score);
  const free = { texts: new Set(open), places: new Set(remaining.list('WHOLE')) };
  for (const { text, shown } of similar) {
    if (free.texts.delete(text) && free.places.delete(shown)) {
      pair(text, shown, 'SIMILAR');
    }
  }

  if (showsContent(pageType)) {
    const title = titleOf(open);
    const heading = remaining.list('WHOLE').find((shown) => shown.heading === 1);
    if (title && heading) {
      pair(title, heading, 'PART');
    }
    const price = largest(
      open.filter(
        ({ text, style, box }) =>
          isPrice(text) && style.decoration !== 'STRIKETHROUGH' && box.y < TOP_OF_PAGE,
      ),
    );
    const shownPrice = largest(
      [...remaining.list('WHOLE'), ...remaining.list('PARTS')].filter(
        ({ text, style, box, inCard }) =>
          !inCard && isPrice(text) && style.decoration !== 'STRIKETHROUGH' && box.y < TOP_OF_PAGE,
      ),
    );
    if (price && shownPrice) {
      pair(price, shownPrice, 'PART');
    }
  }

  return { pairs, missing: open, extra: remaining.list('WHOLE'), alignment: align() };
}

const distanceOf = (a: DesignBox, b: DesignBox) =>
  Math.abs(centreY(a) - centreY(b)) + Math.abs(centreX(a) - centreX(b)) / 2;

const largest = <T extends { style: { fontSize: number }; box: DesignBox }>(
  texts: readonly T[],
): T | undefined =>
  [...texts].sort(
    (a, b) =>
      b.style.fontSize - a.style.fontSize || a.box.y - b.box.y || areaOf(b.box) - areaOf(a.box),
  )[0];

/** The text that plays the title: the largest words near the top, clearly larger than the rest. */
function titleOf(texts: readonly DesignText[]): DesignText | undefined {
  const candidates = texts.filter(({ text, box }) => box.y < TOP_OF_PAGE && /\p{L}/u.test(text));
  const title = largest(candidates.filter(({ text }) => !isPrice(text)));
  const sizes = texts.map(({ style }) => style.fontSize).sort((a, b) => a - b);
  const usual = sizes[Math.floor(sizes.length / 2)] ?? 0;
  return title && (texts.length < 3 || title.style.fontSize >= usual * 1.2) ? title : undefined;
}
