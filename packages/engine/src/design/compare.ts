import type { DesignBox, DesignedPageType, DesignFrame, PageAppearance, PageType } from '@qa/core';
import { areaOf, bottomOf, centreX, centreY, likeness } from './boxes.js';
import { type Matching, matchTexts } from './match.js';
import { isWritten, showsContent } from './pages.js';
import {
  type DesignPicture,
  type DesignSide,
  type DesignText,
  type PageSide,
  readDesign,
  readPage,
  type ShownText,
} from './sides.js';

/** A text of the design that isn't on the page, and what stands there now. */
export interface MissingText {
  design: DesignText;
  instead: ShownText | null;
}

export interface PicturePair {
  design: DesignPicture;
  page: PageSide['pictures'][number];
}

/** A page next to its reference design: what stands for what, before anything is judged. */
export interface DesignFacts {
  pageType: DesignedPageType;
  /** The window the page was looked at in. */
  screen: { width: number; height: number };
  design: DesignSide;
  page: PageSide;
  matching: Matching;
  missing: MissingText[];
  /** Headings and buttons of the page that the design doesn't show. */
  additional: ShownText[];
  pictures: PicturePair[];
  missingPictures: DesignPicture[];
  /** How many of the design's own words the page has. */
  texts: { found: number; of: number };
  /** Whether the page shows enough of the design to say what differs. */
  alike: boolean;
}

/** Longer texts are copy, which the store may change; shorter ones are labels. */
const MAX_LABEL_LETTERS = 60;
/** Texts this near to each other's place are the same spot (px). */
const SAME_SPOT = { aside: 24, down: 40 };
const MAX_SIZE_RATIO = 1.67;
/** Below this share of common words, the frame probably shows something else. */
const MIN_FOUND_SHARE = 0.2;
const MIN_FOUND = 3;
const MIN_PICTURE_SIDE = 80;
const MIN_PICTURE_LIKENESS = 0.2;
/** A missing picture counts from this share of the first screen on: smaller ones are details. */
const MAIN_PICTURE_SHARE = 0.15;

/** The least two boxes are shifted sideways, measured at their left, middle and right. */
export function shiftBetween(design: DesignBox, page: DesignBox): number {
  const shifts = [
    page.x - design.x,
    centreX(page) - centreX(design),
    page.x + page.width - design.x - design.width,
  ];
  return shifts.reduce((least, shift) => (Math.abs(shift) < Math.abs(least) ? shift : least));
}

/**
 * Lays a page next to its reference frame (P10-03, D-085): texts by their words, pictures by their
 * place. Pure: what counts as a difference is decided by `differences.ts` with the project's
 * tolerances.
 */
export function factsOf(input: {
  frame: DesignFrame;
  pageType: DesignedPageType;
  appearance: PageAppearance;
  screen: { width: number; height: number };
  /** The whole page's height (CSS px). */
  pageHeight: number;
}): DesignFacts {
  const { frame, pageType, appearance, screen } = input;
  const design = readDesign(frame);
  const page = readPage(appearance, { width: screen.width, height: input.pageHeight });
  const matching = matchTexts(design, page, pageType);
  const { pairs, alignment } = matching;

  const own = matching.missing.filter(({ sample }) => !sample);
  const found = pairs.filter(({ design: text, by }) => !text.sample && by !== 'PART').length;
  const texts = { found, of: found + own.length };
  const alike =
    found >= Math.min(MIN_FOUND, texts.of) && found > 0 && found >= texts.of * MIN_FOUND_SHARE;

  const { missing, replaced } = replacements(matching.missing, matching, pageType);
  const reach = design.height > 0 ? lowestRow(matching, design, page) : 0;
  const additional = matching.extra.filter(
    (text) =>
      (text.button || (text.heading !== null && !isWritten(pageType))) &&
      !text.inCard &&
      !text.floating &&
      !replaced.has(text) &&
      /\p{L}{2}/u.test(text.text) &&
      centreY(text.box) <= reach,
  );
  const placed = design.pictures
    .filter(({ box }) => Math.min(box.width, box.height) >= MIN_PICTURE_SIDE)
    .map((picture) => ({ picture, expected: alignment.place(picture.box) }));
  const { pictures, missingPictures } = matchPictures(placed, page, screen);
  return {
    pageType,
    screen,
    design,
    page,
    matching,
    missing,
    additional,
    pictures,
    missingPictures,
    texts,
    alike,
  };
}

/**
 * Finds what stands where a text of the design should be, and drops what is only other content. What
 * stands in for a placeholder is no news either: neither is missing, nor is the other additional.
 */
function replacements(
  texts: readonly DesignText[],
  { extra, alignment }: Matching,
  pageType: PageType,
): { missing: MissingText[]; replaced: Set<ShownText> } {
  const replaced = new Set<ShownText>();
  const missing = texts.flatMap((design): MissingText[] => {
    const expected = alignment.place(design.box);
    const [instead = null] = extra
      .filter((shown) => {
        const ratio = shown.style.fontSize / design.style.fontSize;
        return (
          !replaced.has(shown) &&
          !shown.inCard &&
          ratio <= MAX_SIZE_RATIO &&
          ratio >= 1 / MAX_SIZE_RATIO &&
          Math.abs(centreY(shown.box) - centreY(expected)) <=
            Math.max(SAME_SPOT.down, (shown.box.height + expected.height) / 2) &&
          Math.abs(shiftBetween(expected, shown.box)) <= SAME_SPOT.aside
        );
      })
      .sort(
        (a, b) =>
          Math.abs(centreY(a.box) - centreY(expected)) -
          Math.abs(centreY(b.box) - centreY(expected)),
      );
    if (instead) {
      replaced.add(instead);
    }
    if (design.sample) {
      return [];
    }
    const isCopy = design.text.length > MAX_LABEL_LETTERS;
    const isContent = showsContent(pageType) && (instead !== null || isCopy);
    return isContent || (instead && isCopy) ? [] : [{ design, instead }];
  });
  return { missing, replaced };
}

/** How far down the page the design goes: below that, it has nothing to say. */
function lowestRow({ alignment }: Matching, design: DesignSide, page: PageSide): number {
  const end = alignment.place({ x: 0, y: design.height - 1, width: 1, height: 1 });
  return Math.min(page.height, bottomOf(end));
}

function matchPictures(
  placed: readonly { picture: DesignPicture; expected: DesignBox }[],
  page: PageSide,
  screen: { width: number; height: number },
): { pictures: PicturePair[]; missingPictures: DesignPicture[] } {
  const free = new Set(page.pictures);
  const pictures: PicturePair[] = [];
  const missingPictures: DesignPicture[] = [];
  for (const { picture, expected } of [...placed].sort(
    (a, b) => areaOf(b.expected) - areaOf(a.expected),
  )) {
    const [best] = [...free]
      .map((shown) => ({ shown, score: likeness(expected, shown.box) }))
      .sort((a, b) => b.score - a.score);
    if (best && best.score >= MIN_PICTURE_LIKENESS) {
      free.delete(best.shown);
      pictures.push({ design: picture, page: best.shown });
    } else if (areaOf(picture.box) >= screen.width * screen.height * MAIN_PICTURE_SHARE) {
      missingPictures.push(picture);
    }
  }
  return { pictures, missingPictures };
}
