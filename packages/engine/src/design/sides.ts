import type {
  DesignBox,
  DesignFrame,
  DesignNode,
  DesignTextCase,
  DesignTextStyle,
  PageAppearance,
  PageText,
  PaintedBox,
} from '@qa/core';
import { areaOf, bottomOf, cardTexts, centreX, centreY, holds } from './boxes.js';
import { alphaOf, flatten } from './colors.js';
import { keyOf, standsIn } from './words.js';

/** A text of a design as it is drawn, with what surrounds it. */
export interface DesignText {
  /** Letter case applied, spaces collapsed. */
  text: string;
  key: string;
  /** The lines its author broke it into: a footer's links are often one layer. */
  rows: string[];
  box: DesignBox;
  lines: number;
  style: DesignTextStyle;
  /** Parts of it are styled differently. */
  mixed: boolean;
  /** A line lies right under it: its underline, or the border of what follows. */
  lined: boolean;
  /** The color behind it; null over a picture or a gradient. */
  background: string | null;
  /** The painted box around it; null when it stands on the page or a section of it. */
  around: PaintedBox | null;
  /** A few words in the middle of a low box. */
  button: boolean;
  /** Stands in for content of the store: a price, a placeholder, what a product card says. */
  sample: boolean;
}

export interface DesignPicture {
  name: string;
  box: DesignBox;
}

export interface DesignSide {
  width: number;
  height: number;
  texts: DesignText[];
  pictures: DesignPicture[];
}

/** A text of the page, with what surrounds it. */
export interface ShownText extends PageText {
  /** Its place in the page's list of texts. */
  index: number;
  key: string;
  around: PageAppearance['boxes'][number] | null;
  button: boolean;
  /** Part of a product, article or collection card. */
  inCard: boolean;
}

export interface PageSide {
  width: number;
  height: number;
  texts: ShownText[];
  pictures: PageAppearance['pictures'];
}

/** How high a line is when the design leaves it to the font. */
const AUTO_LINE_HEIGHT = 1.2;
const MIN_PICTURE_SIDE = 40;
/** A drawn shape this large, without words of its own, stands in for a picture. */
const MIN_STAND_IN_SIDE = 100;
/** A box as wide as the screen is a section of the page. */
const SECTION_SHARE = 0.95;
const UNDERLINE = { maxHeight: 4, maxGap: 8 };
const BUTTON = { minHeight: 20, maxHeight: 80, maxWidth: 480, maxLetters: 40, offCentre: 0.2 };

/** Letters are about this wide, in parts of their size: a bit more than most texts need. */
const LETTER_WIDTH = 0.6;

const widthOf = (text: string, style: DesignTextStyle): number =>
  text.length * (style.fontSize * LETTER_WIDTH + style.letterSpacing);

/** A text layer may be drawn higher than its words need: what fits on a line is on one. */
function linesOf(rows: readonly string[], box: DesignBox, style: DesignTextStyle): number {
  const lineHeight = style.lineHeight ?? style.fontSize * AUTO_LINE_HEIGHT;
  return rows.every((row) => widthOf(row.trim(), style) <= box.width)
    ? Math.max(rows.length, 1)
    : Math.max(rows.length, Math.round(box.height / Math.max(1, lineHeight)), 1);
}

/** Around the words, as a browser measures them: a text layer may be drawn far wider. */
function wordsBox(text: string, box: DesignBox, lines: number, style: DesignTextStyle): DesignBox {
  const width = widthOf(text, style);
  if (lines > 1 || width * 1.2 >= box.width) {
    return box;
  }
  const aside = { LEFT: 0, JUSTIFIED: 0, CENTER: 0.5, RIGHT: 1 }[style.align];
  return { ...box, x: box.x + (box.width - width) * aside, width };
}

/** A few words in the middle of a box a finger or two high. */
function isButton(
  box: DesignBox | null,
  text: { text: string; box: DesignBox; lines: number },
): boolean {
  return (
    box !== null &&
    box.height >= BUTTON.minHeight &&
    box.height <= BUTTON.maxHeight &&
    box.width <= BUTTON.maxWidth &&
    text.lines === 1 &&
    text.text.length <= BUTTON.maxLetters &&
    Math.abs(centreX(text.box) - centreX(box)) <= box.width * BUTTON.offCentre
  );
}

// ---------- the design ----------

const casedAs = (text: string, letterCase: DesignTextCase): string => {
  switch (letterCase) {
    case 'UPPER':
      return text.toUpperCase();
    case 'LOWER':
      return text.toLowerCase();
    case 'TITLE':
      return text.replace(
        /(^|[^\p{L}\p{N}'’])(\p{L})/gu,
        (_match, before: string, letter: string) => before + letter.toUpperCase(),
      );
    default:
      return text;
  }
};

/** A color as seen through its layer's own transparency. */
function faded(color: string, opacity: number): string {
  if (opacity >= 1) {
    return color;
  }
  const alpha = Math.round(alphaOf(color) * opacity * 255);
  return `${color.slice(0, 7)}${alpha.toString(16).padStart(2, '0')}`;
}

function fillOf(node: DesignNode): string | null {
  const [lowest, ...above] = node.fills;
  if (lowest === undefined) {
    return null;
  }
  // Fills lie on each other; below the lowest there is nothing to mix with.
  return faded(
    above.reduce((below, top) => (alphaOf(below) === 1 ? flatten(top, below) : top), lowest),
    node.opacity,
  );
}

const paintOf = (node: DesignNode): PaintedBox => ({
  box: node.box,
  fill: node.gradient ? null : fillOf(node),
  gradient: node.gradient,
  stroke: node.stroke,
  radius: node.radius,
  shadows: node.shadows,
});

/** What lies behind a point of the frame, from the layer painted just before `index` down. */
function backgroundAt(frame: DesignFrame, index: number, x: number, y: number): string | null {
  const fills: string[] = [];
  for (const node of frame.nodes.slice(0, index).reverse()) {
    if (node.kind === 'TEXT' || node.opacity === 0 || !holds(node.box, x, y)) {
      continue;
    }
    if (node.kind === 'IMAGE' || node.gradient) {
      return null;
    }
    const fill = fillOf(node);
    if (fill) {
      fills.push(fill);
    }
    if (fill && alphaOf(fill) === 1) {
      break;
    }
  }
  const base = flatten(frame.background ?? '#ffffff', '#ffffff');
  return fills.reduceRight((below, top) => flatten(top, below), base);
}

/** The smallest painted box around a text, unless that is the page or a section of it. */
function boxAround(frame: DesignFrame, index: number, text: DesignBox): DesignNode | null {
  const [x, y] = [centreX(text), centreY(text)];
  let smallest: DesignNode | null = null;
  for (const node of frame.nodes.slice(0, index)) {
    const wraps =
      (node.kind === 'SHAPE' || node.kind === 'CONTAINER') &&
      node.opacity > 0 &&
      holds(node.box, x, y) &&
      node.box.width >= text.width - 4 &&
      node.box.height >= text.height - 4;
    if (wraps && (smallest === null || areaOf(node.box) <= areaOf(smallest.box))) {
      smallest = node;
    }
  }
  return smallest && smallest.box.width < frame.width * SECTION_SHARE ? smallest : null;
}

/** Whether a line as wide as the text is drawn right under it. */
function hasLine(frame: DesignFrame, text: DesignBox): boolean {
  const reach = text.width * 0.1 + 4;
  return frame.nodes.some(
    ({ kind, box, opacity }) =>
      kind === 'SHAPE' &&
      opacity > 0 &&
      box.height <= UNDERLINE.maxHeight &&
      Math.abs(box.y - bottomOf(text)) <= UNDERLINE.maxGap &&
      Math.abs(centreX(box) - centreX(text)) <= reach &&
      Math.abs(box.width - text.width) <= reach * 2,
  );
}

/** A frame of the design, read for a comparison with a page. */
export function readDesign(frame: DesignFrame): DesignSide {
  const layers = frame.nodes.flatMap((node, index) => {
    const drawn = node.text ? casedAs(node.text.characters, node.text.style.textCase) : '';
    return node.text && node.opacity > 0 && /\S/.test(drawn)
      ? [{ node, index, style: node.text.style, mixed: node.text.mixed, drawn }]
      : [];
  });
  const pictures = frame.nodes.flatMap((node) =>
    node.kind === 'IMAGE' && Math.min(node.box.width, node.box.height) >= MIN_PICTURE_SIDE
      ? [{ name: node.name, box: node.box }]
      : [],
  );
  const standIns = frame.nodes.flatMap((node) =>
    node.kind === 'SHAPE' &&
    Math.min(node.box.width, node.box.height) >= MIN_STAND_IN_SIDE &&
    node.box.width < frame.width * SECTION_SHARE
      ? [node.box]
      : [],
  );
  const inCards = cardTexts(
    [...pictures.map(({ box }) => box), ...standIns],
    layers.map(({ node }) => node.box),
  );
  return {
    width: frame.width,
    height: frame.height,
    pictures,
    texts: layers.map(({ node, index, style, mixed, drawn }, place) => {
      const text = drawn.replace(/\s+/g, ' ').trim();
      const rows = drawn.split(/[\n\r\u2028\u2029]+/).filter((row) => /\S/.test(row));
      const lines = linesOf(rows, node.box, style);
      const box = wordsBox(text, node.box, lines, style);
      const holder = boxAround(frame, index, box);
      const around = holder ? paintOf(holder) : null;
      return {
        text,
        key: keyOf(text),
        rows,
        box,
        lines,
        style: { ...style, color: style.color ? faded(style.color, node.opacity) : null },
        mixed,
        lined: hasLine(frame, box),
        background: backgroundAt(frame, index, centreX(box), centreY(box)),
        around,
        button: isButton(around?.box ?? null, { text, box, lines }),
        sample: standsIn(text) || inCards.has(place),
      };
    }),
  };
}

/** A text layer's own lines as texts, each in its share of the layer's box. */
export function rowsOf(text: DesignText): DesignText[] {
  const height = text.box.height / text.rows.length;
  return text.rows.map((row, index) => {
    const words = row.replace(/\s+/g, ' ').trim();
    return {
      ...text,
      text: words,
      key: keyOf(words),
      rows: [row],
      lines: 1,
      box: { ...text.box, y: text.box.y + index * height, height },
      sample: text.sample || standsIn(words),
    };
  });
}

// ---------- the page ----------

/** A page as the browser measured it, read for a comparison with a design. */
export function readPage(
  { texts, boxes, pictures }: PageAppearance,
  screen: { width: number; height: number },
): PageSide {
  const inCards = cardTexts(
    pictures.map(({ box }) => box),
    texts.map(({ box }) => box),
  );
  return {
    ...screen,
    pictures,
    texts: texts.map((text, index) => {
      const holder = text.paintedBy === null ? null : (boxes[text.paintedBy] ?? null);
      const around = holder && holder.box.width < screen.width * SECTION_SHARE ? holder : null;
      return {
        ...text,
        index,
        key: keyOf(text.text),
        around,
        button: text.interactive && isButton(around?.box ?? null, text),
        inCard: inCards.has(index),
      };
    }),
  };
}
