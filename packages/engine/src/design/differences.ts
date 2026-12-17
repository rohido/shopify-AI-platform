import type {
  DesignAspect,
  DesignBox,
  DesignChange,
  DesignDifference,
  DesignElement,
  PaintedBox,
} from '@qa/core';
import { groupBy } from '../rules/helpers.js';
import { areaOf, around, bottomOf, centreX, centreY, overlapX } from './boxes.js';
import { alphaOf, colorDistance, flatten } from './colors.js';
import { type DesignFacts, shiftBetween } from './compare.js';
import { drawnWeight, sameTypeface } from './fonts.js';
import type { TextPair } from './match.js';
import { showsContent } from './pages.js';
import type { ShownText } from './sides.js';
import { changedWords, letterCaseOf } from './words.js';

/**
 * Where a page differs from its design (P10-03): one function per aspect, with the tolerances a
 * project can tune. What differs in the same way is one difference with many elements.
 */

/** Elements listed per difference; `total` keeps the real number. */
const MAX_ELEMENTS = 20;
const MAX_LABEL = 60;

interface Found {
  element: DesignElement;
  changes: DesignChange[];
}

const px = (value: number) => `${Math.round(value * 10) / 10} px`;
const sizeOf = ({ width, height }: DesignBox) => `${Math.round(width)} × ${Math.round(height)} px`;
const quoted = (text: string) =>
  `“${text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL - 1).trimEnd()}…` : text}”`;
const isChange = (change: DesignChange | false | null): change is DesignChange => !!change;
const rounded = ({ x, y, width, height }: DesignBox): DesignBox => ({
  x: Math.round(x),
  y: Math.round(y),
  width: Math.round(width),
  height: Math.round(height),
});

function elementOf(facts: DesignFacts, pair: TextPair, shown: DesignBox = pair.page.box) {
  return {
    label: quoted(pair.page.text),
    selector: pair.page.selector,
    box: rounded(shown),
    designBox: rounded(facts.matching.alignment.place(pair.design.box)),
  };
}

/** One difference per set of equal changes, in the order of the page. */
function grouped(aspect: DesignAspect, found: readonly Found[]): DesignDifference[] {
  const place = ({ box, designBox }: DesignElement) => box ?? designBox ?? { x: 0, y: 0 };
  const inOrder = (a: DesignElement, b: DesignElement) =>
    place(a).y - place(b).y || place(a).x - place(b).x;
  const groups = [
    ...groupBy(
      found.filter(({ changes }) => changes.length > 0),
      ({ changes }) => JSON.stringify(changes),
    ).values(),
  ];
  return groups
    .map((group) => {
      const elements = group.map(({ element }) => element).sort(inOrder);
      return {
        aspect,
        elements: elements.slice(0, MAX_ELEMENTS),
        total: elements.length,
        changes: group[0]?.changes ?? [],
      };
    })
    .sort((a, b) => inOrder(a.elements[0] as DesignElement, b.elements[0] as DesignElement));
}

// ---------- texts ----------

export interface TypographyTolerance {
  sizePx: number;
  lineHeightPx: number;
  letterSpacingPx: number;
  weight: number;
}

const UNDECORATED = 'NONE';

export function typographyDifferences(
  facts: DesignFacts,
  tolerance: TypographyTolerance,
): DesignDifference[] {
  return grouped(
    'TYPOGRAPHY',
    facts.matching.pairs.map((pair) => {
      const { design, page } = pair;
      const [wanted, shown] = [design.style, page.style];
      const weights = [drawnWeight(wanted), drawnWeight(shown)] as const;
      const cases = [letterCaseOf(design.text), letterCaseOf(page.text)] as const;
      // How a product's name is written is the store's business.
      const isName = design.sample || (showsContent(facts.pageType) && page.heading === 1);
      const changes = [
        !sameTypeface(wanted.fontFamily, shown.fontFamily) && {
          property: 'Font',
          design: wanted.fontFamily,
          page: shown.fontFamily,
        },
        Math.abs(wanted.fontSize - shown.fontSize) > tolerance.sizePx && {
          property: 'Size',
          design: px(wanted.fontSize),
          page: px(shown.fontSize),
        },
        wanted.lineHeight !== null &&
          shown.lineHeight !== null &&
          Math.abs(wanted.lineHeight - shown.lineHeight) > tolerance.lineHeightPx && {
            property: 'Line height',
            design: px(wanted.lineHeight),
            page: px(shown.lineHeight),
          },
        // Parts of a mixed text have styles of their own; the layer only tells its base style.
        !design.mixed &&
          Math.abs(weights[0] - weights[1]) > tolerance.weight && {
            property: 'Weight',
            design: String(weights[0]),
            page: String(weights[1]),
          },
        !design.mixed &&
          wanted.italic !== shown.italic && {
            property: 'Style',
            design: wanted.italic ? 'italic' : 'upright',
            page: shown.italic ? 'italic' : 'upright',
          },
        Math.abs(wanted.letterSpacing - shown.letterSpacing) > tolerance.letterSpacingPx && {
          property: 'Letter spacing',
          design: px(wanted.letterSpacing),
          page: px(shown.letterSpacing),
        },
        pair.by === 'EXACT' &&
          !isName &&
          !wanted.textCase.startsWith('SMALL_CAPS') &&
          cases[0] !== cases[1] && { property: 'Letter case', design: cases[0], page: cases[1] },
        !design.mixed &&
          wanted.decoration !== shown.decoration &&
          !(design.lined && shown.decoration === 'UNDERLINE') && {
            property: 'Line',
            design: decorationName(wanted.decoration),
            page: decorationName(shown.decoration),
          },
        design.lines > 1 &&
          page.lines > 1 &&
          wanted.align !== shown.align && {
            property: 'Alignment',
            design: wanted.align.toLowerCase(),
            page: shown.align.toLowerCase(),
          },
      ].filter(isChange);
      return { element: elementOf(facts, pair), changes };
    }),
  );
}

const decorationName = (decoration: string) =>
  decoration === UNDECORATED ? 'none' : decoration.toLowerCase();

// ---------- colors ----------

export interface ColorTolerance {
  /** How far apart two colors may look (CIEDE2000). */
  distance: number;
}

/** The eye tells areas apart sooner than letters: a pale grey section shows on a white page. */
const AREA_SHARE = 0.5;

export function colorDifferences(
  facts: DesignFacts,
  { distance }: ColorTolerance,
): DesignDifference[] {
  const grounds = new Set<string>();
  const found = facts.matching.pairs.flatMap((pair): Found[] => {
    const { design, page } = pair;
    const element = elementOf(facts, pair);
    const list: Found[] = [];
    const [wanted, shown] = [design.style.color, page.style.color];
    if (wanted && shown && !design.mixed) {
      const letters = flatten(wanted, design.background ?? page.background ?? '#ffffff');
      const drawn = flatten(shown, page.background ?? design.background ?? '#ffffff');
      if (colorDistance(letters, drawn) > distance) {
        list.push({ element, changes: [{ property: 'Text color', design: letters, page: drawn }] });
      }
    }
    if (
      design.background &&
      page.background &&
      colorDistance(design.background, page.background) > distance * AREA_SHARE
    ) {
      // A box is one element, however many texts it holds.
      const holder = page.around;
      const key = holder?.selector ?? page.selector;
      if (!grounds.has(key)) {
        grounds.add(key);
        list.push({
          element: holder
            ? {
                ...element,
                selector: holder.selector,
                box: rounded(holder.box),
                designBox: design.around
                  ? rounded(facts.matching.alignment.place(design.around.box))
                  : element.designBox,
              }
            : element,
          changes: [{ property: 'Background', design: design.background, page: page.background }],
        });
      }
    }
    return list;
  });
  return grouped('COLORS', found);
}

// ---------- buttons and boxes ----------

export interface BoxTolerance {
  sizePx: number;
  radiusPx: number;
}

/** Boxes whose areas differ more than this aren't the same box. */
const MAX_AREA_RATIO = 2;
/** Widths follow the words and their font; they may differ this much more than heights. */
const WIDTH_SLACK = { px: 16, share: 0.12 };
/** A box this wide follows the screen. */
const FLUID_SHARE = 0.6;
/** Buttons and fields are this high at most (px); a higher box is as high as its content. */
const MAX_CONTROL_HEIGHT = 80;
const INVISIBLE = 2;
/** From here on the eye finds a line without looking for it. */
const CLEAR = 4;

function cornersOf({ radius, box }: PaintedBox): number[] {
  const most = Math.min(box.width, box.height) / 2;
  return (Array.isArray(radius) ? radius : Array<number>(4).fill(radius ?? 0)).map((corner) =>
    Math.min(corner, most),
  );
}

function cornerName(painted: PaintedBox): string {
  const corners = cornersOf(painted);
  const [first = 0] = corners;
  if (first > 2 && corners.every((corner) => corner >= painted.box.height / 2 - 0.5)) {
    return 'fully round';
  }
  return corners.every((corner) => corner === first)
    ? px(first)
    : `${corners.map((corner) => Math.round(corner)).join(' / ')} px`;
}

/** A line in the color of what it lies on isn't one; `contrast` says how clearly it shows. */
function borderOf({ stroke, fill }: PaintedBox, background: string | null) {
  if (!stroke) {
    return null;
  }
  const below = fill && alphaOf(fill) === 1 ? fill : background;
  const contrast = below ? colorDistance(flatten(stroke.color, below), below) : CLEAR;
  return contrast < INVISIBLE ? null : { ...stroke, contrast };
}

const shadowOf = ({ shadows }: PaintedBox) =>
  shadows.find(({ inset, color }) => !inset && alphaOf(color) > 0.03) ?? null;

function boxChanges(
  design: { box: PaintedBox; background: string | null },
  page: { box: PaintedBox; background: string | null },
  tolerance: BoxTolerance,
  isButton: boolean,
  screens: { design: number; page: number },
): DesignChange[] {
  const [wanted, shown] = [design.box.box, page.box.box];
  const isFluid =
    wanted.width > screens.design * FLUID_SHARE || shown.width > screens.page * FLUID_SHARE;
  const corners = cornersOf(design.box).map((corner, index) =>
    Math.abs(corner - (cornersOf(page.box)[index] ?? 0)),
  );
  const cornerNames = [cornerName(design.box), cornerName(page.box)] as const;
  const borders = [
    borderOf(design.box, design.background),
    borderOf(page.box, page.background),
  ] as const;
  const shadows = [shadowOf(design.box), shadowOf(page.box)] as const;
  const borderName = (border: PaintedBox['stroke']) =>
    border ? `${px(border.weight)} ${border.color.slice(0, 7)}` : 'none';
  const shadowName = (shadow: ReturnType<typeof shadowOf>) =>
    shadow ? `${shadow.x} ${shadow.y} ${shadow.blur} ${shadow.color}` : 'none';
  const isControl = wanted.height <= MAX_CONTROL_HEIGHT && shown.height <= MAX_CONTROL_HEIGHT;
  return [
    isControl &&
      Math.abs(wanted.height - shown.height) > tolerance.sizePx && {
        property: 'Height',
        design: px(wanted.height),
        page: px(shown.height),
      },
    isButton &&
      !isFluid &&
      Math.abs(wanted.width - shown.width) >
        Math.max(WIDTH_SLACK.px, tolerance.sizePx, wanted.width * WIDTH_SLACK.share) && {
        property: 'Width',
        design: px(wanted.width),
        page: px(shown.width),
      },
    // A fully round box has other corners when it is higher, and looks the same.
    Math.max(...corners) > tolerance.radiusPx &&
      cornerNames[0] !== cornerNames[1] && {
        property: 'Corners',
        design: cornerNames[0],
        page: cornerNames[1],
      },
    (borders[0] && borders[1]
      ? Math.abs(borders[0].weight - borders[1].weight) >= 1
      : (borders[0] ?? borders[1] ?? { contrast: 0 }).contrast >= CLEAR) && {
      property: 'Border',
      design: borderName(borders[0]),
      page: borderName(borders[1]),
    },
    (shadows[0] === null) !== (shadows[1] === null) && {
      property: 'Shadow',
      design: shadowName(shadows[0]),
      page: shadowName(shadows[1]),
    },
  ].filter(isChange);
}

export function boxDifferences(facts: DesignFacts, tolerance: BoxTolerance): DesignDifference[] {
  const screens = { design: facts.design.width, page: facts.page.width };
  const judged = new Set<PaintedBox>();
  const found = facts.matching.pairs.flatMap((pair): Found[] => {
    const { design, page } = pair;
    if (pair.by === 'PART') {
      return [];
    }
    const holder = page.around;
    const element = {
      ...elementOf(facts, pair, holder?.box),
      ...(holder ? { selector: holder.selector } : {}),
      ...(design.around
        ? { designBox: rounded(facts.matching.alignment.place(design.around.box)) }
        : {}),
    };
    if (design.button !== page.button) {
      // Only where one of them has no box at all: a label on a card may look like a button.
      const bare = design.button ? page.around === null : design.around === null;
      const [wanted, shown] = [design.around?.box, holder?.box];
      return bare
        ? [
            {
              element,
              changes: [
                {
                  property: 'Button',
                  design: design.button && wanted ? sizeOf(wanted) : 'plain text',
                  page: page.button && shown ? sizeOf(shown) : 'plain text',
                },
              ],
            },
          ]
        : [];
    }
    if (!design.around || !holder || judged.has(holder)) {
      return [];
    }
    judged.add(holder);
    const ratio = areaOf(design.around.box) / Math.max(1, areaOf(holder.box));
    if (!design.button && (ratio > MAX_AREA_RATIO || ratio < 1 / MAX_AREA_RATIO)) {
      return [];
    }
    const changes = boxChanges(
      { box: design.around, background: design.background },
      { box: holder, background: page.background },
      tolerance,
      design.button,
      screens,
    );
    return [{ element, changes }];
  });
  return grouped('BOXES', found);
}

// ---------- placement ----------

export interface PlacementTolerance {
  shiftPx: number;
  gapPx: number;
}

/** Words on one line this close to each other make a row: a menu, a breadcrumb (px). */
const ROW = { down: 10, between: 64 };
/** Parts that moved by about the same amount moved together (px). */
const SAME_SHIFT = 6;
/** Below this ratio of widths, a screen has another layout than its design. */
const MIN_WIDTH_RATIO = 0.75;
const GAP_SLACK = 0.3;
/** Neighbours further apart than this in the design don't belong together (px). */
const MAX_GAP = 240;
const HEADING_RATIO = 1.25;
/** Two headings have changed places when both sides are clear about their order (px). */
const CLEARLY_ABOVE = 24;

export function placementDifferences(
  facts: DesignFacts,
  tolerance: PlacementTolerance,
): DesignDifference[] {
  const widths = [facts.design.width, facts.page.width];
  if (Math.min(...widths) / Math.max(...widths) < MIN_WIDTH_RATIO) {
    return [];
  }
  return [
    ...shifted(facts, tolerance.shiftPx),
    ...grouped('PLACEMENT', [...gaps(facts, tolerance.gapPx), ...reordered(facts)]),
  ];
}

/** Rows of the design, and whatever stands alone. */
function rows(pairs: readonly TextPair[]): TextPair[][] {
  const result: TextPair[][] = [];
  const sorted = [...pairs].sort(
    (a, b) => a.design.box.x - b.design.box.x || a.design.box.y - b.design.box.y,
  );
  for (const pair of sorted) {
    const row = result.find((each) => {
      const last = each.at(-1)?.design.box;
      const { box } = pair.design;
      return (
        last !== undefined &&
        Math.abs(centreY(last) - centreY(box)) <= ROW.down &&
        box.x >= last.x + last.width &&
        box.x - last.x - last.width <= ROW.between
      );
    });
    if (row) {
      row.push(pair);
    } else {
      result.push([pair]);
    }
  }
  return result;
}

/** What a side of the screen cuts off, like a running line or a row's last card, has no place of its own. */
const isWhole = ({ x, width }: DesignBox, screen: { width: number }) =>
  x >= -1 && x + width <= screen.width + 1;

function shifted(facts: DesignFacts, shiftPx: number): DesignDifference[] {
  const { design, page, matching } = facts;
  const aside = (page.width - design.width) / 2;
  // A button is in its place when its box is, however wide that is.
  const places = (pair: TextPair) => {
    const boxes = [pair.design.around?.box, pair.page.around?.box] as const;
    return pair.design.button && pair.page.button && boxes[0] && boxes[1]
      ? { design: boxes[0], page: boxes[1] }
      : { design: pair.design.box, page: pair.page.box };
  };
  const placed = matching.pairs.filter(
    (pair) =>
      pair.by !== 'PART' && isWhole(pair.design.box, design) && isWhole(pair.page.box, page),
  );
  const moves = rows(placed).flatMap((row) => {
    const shown = row.map((pair) => pair.page.box);
    const level = shown.every(
      (box) => Math.abs(centreY(box) - centreY(shown[0] as DesignBox)) <= ROW.down * 2,
    );
    // A menu is in place as a whole, though a wider font moves its items apart.
    const units = level ? [row] : row.map((pair) => [pair]);
    return units.flatMap((unit) => {
      const wanted = around(unit.map((pair) => places(pair).design));
      const drawn = around(unit.map((pair) => places(pair).page));
      // Of a centred text only the middle is certain: its layer may be wider than the words.
      const isCentred = unit.length === 1 && unit[0]?.design.style.align === 'CENTER';
      const between = isCentred
        ? (from: DesignBox, to: DesignBox) => centreX(to) - centreX(from)
        : shiftBetween;
      // Kept to the left, the middle or the right: a frame and a screen rarely are equally wide.
      const [shift = 0] = [aside, 0, aside * 2]
        .map((offset) => between({ ...wanted, x: wanted.x + offset }, drawn))
        .sort((a, b) => Math.abs(a) - Math.abs(b));
      return Math.abs(shift) > shiftPx ? unit.map((pair) => ({ pair, shift })) : [];
    });
  });
  const together: { pair: TextPair; shift: number }[][] = [];
  for (const move of [...moves].sort((a, b) => a.shift - b.shift)) {
    const last = together.at(-1);
    if (last && Math.abs((last[0]?.shift ?? 0) - move.shift) <= SAME_SHIFT) {
      last.push(move);
    } else {
      together.push([move]);
    }
  }
  return together.flatMap((group) => {
    const shift = group[Math.floor(group.length / 2)]?.shift ?? 0;
    const change = {
      property: 'Position',
      design: 'in its place',
      page: `${Math.round(Math.abs(shift))} px further ${shift > 0 ? 'right' : 'left'}`,
    };
    return grouped(
      'PLACEMENT',
      group.map(({ pair }) => ({ element: elementOf(facts, pair), changes: [change] })),
    );
  });
}

interface Item {
  box: DesignBox;
  pair: TextPair | null;
}

/** The nearest item below in the same column, with nothing beside the way there. */
function below(from: DesignBox, items: readonly Item[]): Item | null {
  const under = items
    .filter(({ box }) => box.y >= bottomOf(from) - 2)
    .sort((a, b) => a.box.y - b.box.y);
  const next = under.find(({ box }) => overlapX(box, from) > 0);
  if (!next) {
    return null;
  }
  const column = around([from, next.box]);
  const isFree = under.every(
    ({ box }) => bottomOf(box) > next.box.y || overlapX(box, column) === 0,
  );
  return isFree ? next : null;
}

/** Around a text's lines, not only its letters, like a text layer. */
function lineBox({ box, lines, style }: ShownText): DesignBox {
  if (style.lineHeight === null) {
    return box;
  }
  const letters = box.height - (lines - 1) * style.lineHeight;
  const pad = (style.lineHeight - letters) / 2;
  return { ...box, y: box.y - pad, height: box.height + 2 * pad };
}

/** Space between neighbours with nothing in between: a section's padding, a heading's margin. */
function gaps(facts: DesignFacts, gapPx: number): Found[] {
  const { design, page, matching } = facts;
  const pairOfIndex = new Map(
    matching.pairs.map((pair) => [pair.page.partOf ?? pair.page.index, pair]),
  );
  const wanted: Item[] = [
    ...matching.pairs.map((pair) => ({ box: pair.design.box, pair })),
    ...matching.missing.map(({ box }) => ({ box, pair: null })),
    ...design.pictures.map(({ box }) => ({ box, pair: null })),
  ];
  const shown: Item[] = [
    ...page.texts
      .filter(({ partOf }) => partOf === null)
      .map((text) => ({ box: lineBox(text), pair: pairOfIndex.get(text.index) ?? null })),
    ...page.pictures.map(({ box }) => ({ box, pair: null })),
  ];
  const reached = new Set<TextPair>();
  const fromBelow = [...matching.pairs].sort(
    (a, b) => bottomOf(b.design.box) - bottomOf(a.design.box),
  );
  return fromBelow.flatMap((pair): Found[] => {
    if (pair.by === 'PART' || pair.page.partOf !== null) {
      return [];
    }
    const here = lineBox(pair.page);
    const next = below(pair.design.box, wanted)?.pair;
    if (!next || next.by === 'PART' || reached.has(next) || below(here, shown)?.pair !== next) {
      return [];
    }
    reached.add(next);
    const designGap = next.design.box.y - bottomOf(pair.design.box);
    if (designGap > MAX_GAP) {
      return [];
    }
    const end = bottomOf(here);
    const pageGap = lineBox(next.page).y - end;
    if (Math.abs(designGap - pageGap) <= Math.max(gapPx, designGap * GAP_SLACK)) {
      return [];
    }
    const both = around([here, lineBox(next.page)]);
    return [
      {
        element: {
          label: `${quoted(pair.page.text)} to ${quoted(next.page.text)}`,
          selector: pair.page.selector,
          box: rounded({ ...both, y: end, height: Math.max(pageGap, 4) }),
          designBox: null,
        },
        changes: [{ property: 'Space between', design: px(designGap), page: px(pageGap) }],
      },
    ];
  });
}

/** Headings that changed places: those that stand in the way of the design's order. */
function reordered(facts: DesignFacts): Found[] {
  const sizes = facts.design.texts.map(({ style }) => style.fontSize).sort((a, b) => a - b);
  const usual = sizes[Math.floor(sizes.length / 2)] ?? 0;
  let headings = facts.matching.pairs.filter(
    ({ by, design, page }) =>
      by === 'EXACT' &&
      !design.sample &&
      (page.heading !== null || design.style.fontSize >= usual * HEADING_RATIO),
  );
  const isAbove = (a: DesignBox, b: DesignBox) => b.y - bottomOf(a) >= -CLEARLY_ABOVE && b.y > a.y;
  const swapped = (a: TextPair, b: TextPair) =>
    (isAbove(a.design.box, b.design.box) && isAbove(b.page.box, a.page.box)) ||
    (isAbove(b.design.box, a.design.box) && isAbove(a.page.box, b.page.box));
  const found: Found[] = [];
  for (;;) {
    const [worst] = headings
      .map((pair) => ({ pair, others: headings.filter((other) => swapped(pair, other)) }))
      .sort((a, b) => b.others.length - a.others.length);
    const other = worst?.others[0];
    if (!worst || !other) {
      return found;
    }
    const before = worst.pair.design.box.y < other.design.box.y;
    const name = quoted(other.page.text);
    found.push({
      element: elementOf(facts, worst.pair),
      changes: [
        {
          property: 'Order',
          design: `${before ? 'above' : 'below'} ${name}`,
          page: `${before ? 'below' : 'above'} ${name}`,
        },
      ],
    });
    headings = headings.filter((pair) => pair !== worst.pair);
  }
}

// ---------- pictures ----------

export interface PictureTolerance {
  sizePercent: number;
}

const MIN_PICTURE_CHANGE = 16;

export function pictureDifferences(
  facts: DesignFacts,
  { sizePercent }: PictureTolerance,
): DesignDifference[] {
  const differs = (wanted: number, shown: number) =>
    Math.abs(wanted - shown) > Math.max(MIN_PICTURE_CHANGE, (wanted * sizePercent) / 100);
  return grouped(
    'PICTURES',
    facts.pictures.map(({ design, page }) => {
      // Edge to edge, a picture is as wide as the screen, whatever the frame's width.
      const isWide = design.box.width >= facts.design.width * 0.95;
      const width = isWide ? facts.page.width : design.box.width;
      // One that fills the first screen is as high as that: a frame can be of any height.
      const isScreen =
        page.box.y < facts.screen.height / 3 &&
        Math.abs(bottomOf(page.box) - facts.screen.height) <= 2;
      const changed =
        differs(width, page.box.width) ||
        (!isScreen && differs(design.box.height, page.box.height));
      return {
        element: {
          label: `Picture ${quoted(design.name)}`,
          selector: page.selector,
          box: rounded(page.box),
          designBox: rounded(facts.matching.alignment.place(design.box)),
        },
        changes: changed
          ? [{ property: 'Size', design: sizeOf(design.box), page: sizeOf(page.box) }]
          : [],
      };
    }),
  );
}

// ---------- missing and additional ----------

export function missingDifferences(facts: DesignFacts): DesignDifference[] {
  const { alignment, pairs } = facts.matching;
  const texts = facts.missing.map(
    ({ design, instead }): Found => ({
      element: {
        label: quoted(design.text),
        selector: instead?.selector ?? null,
        box: instead ? rounded(instead.box) : null,
        designBox: rounded(
          alignment.place(design.button && design.around ? design.around.box : design.box),
        ),
      },
      changes: [
        {
          property: design.button ? 'Button' : 'Text',
          design: 'shown',
          page: instead ? `${quoted(instead.text)} instead` : 'missing',
        },
      ],
    }),
  );
  const reworded = pairs
    .filter(({ by }) => by === 'SIMILAR')
    .map((pair): Found => {
      const [design, page] = changedWords(pair.design.text, pair.page.text);
      return {
        element: elementOf(facts, pair),
        changes: [{ property: 'Wording', design: `“${design}”`, page: `“${page}”` }],
      };
    });
  const pictures = facts.missingPictures.map(
    ({ name, box }): Found => ({
      element: {
        label: `Picture ${quoted(name)}, ${sizeOf(box)}`,
        selector: null,
        box: null,
        designBox: rounded(alignment.place(box)),
      },
      changes: [{ property: 'Picture', design: 'shown', page: 'missing' }],
    }),
  );
  return grouped('MISSING', [...texts, ...reworded, ...pictures]);
}

export function additionalDifferences(facts: DesignFacts): DesignDifference[] {
  return grouped(
    'ADDITIONAL',
    facts.additional.map((text) => ({
      element: {
        label: quoted(text.text),
        selector: text.around && text.button ? text.around.selector : text.selector,
        box: rounded(text.around && text.button ? text.around.box : text.box),
        designBox: null,
      },
      changes: [
        { property: text.button ? 'Button' : 'Heading', design: 'not there', page: 'shown' },
      ],
    })),
  );
}
