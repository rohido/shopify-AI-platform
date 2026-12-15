import type { Box, DesignFrame, PageAppearance } from '@qa/core';
import { colorDistance, flatten } from './colors.js';

/** What a design is made of: its palette and its type scale (P10-03). */
export interface DesignTokens {
  colors: string[];
  fontSizes: number[];
  /** How many texts say so: a frame with two words is no style guide. */
  texts: number;
}

const WHITE = '#ffffff';

/** A color as it is written, and as it looks on white when translucent. */
const looksOf = (color: string): string[] => [color.slice(0, 7), flatten(color, WHITE)];

export function tokensOf(frames: Iterable<DesignFrame>): DesignTokens {
  const colors = new Set<string>();
  const fontSizes = new Set<number>();
  let texts = 0;
  const add = (color: string | null | undefined) => {
    for (const look of color ? looksOf(color) : []) {
      colors.add(look);
    }
  };
  for (const { background, nodes } of frames) {
    add(background);
    for (const { text, fills, stroke } of nodes) {
      fills.forEach(add);
      add(stroke?.color);
      if (text && text.style.fontSize > 0) {
        add(text.style.color);
        fontSizes.add(text.style.fontSize);
        texts += 1;
      }
    }
  }
  return { colors: [...colors], fontSizes: [...fontSizes].sort((a, b) => a - b), texts };
}

export function mergeTokens(parts: readonly DesignTokens[]): DesignTokens {
  return {
    colors: [...new Set(parts.flatMap(({ colors }) => colors))],
    fontSizes: [...new Set(parts.flatMap(({ fontSizes }) => fontSizes))].sort((a, b) => a - b),
    texts: parts.reduce((sum, { texts }) => sum + texts, 0),
  };
}

/** Below this, a design says too little to hold a store's styles against it. */
const MIN_TEXTS = 10;
const MIN_FONT_SIZES = 2;
export const isStyleGuide = ({ texts, fontSizes }: DesignTokens): boolean =>
  texts >= MIN_TEXTS && fontSizes.length >= MIN_FONT_SIZES;

/** Where a value that isn't the design's is used on one screen. */
export interface Use {
  label: string;
  box: Box;
}

/** A color or font size of the store that the design doesn't have. */
export interface OffToken<Value> {
  value: Value;
  /** The design's own value closest to it. */
  nearest: Value;
  /** Per screen, by its place in the list that was passed. */
  uses: Map<number, Use[]>;
  total: number;
}

const labelOf = (text: string) => `“${text.length > 40 ? `${text.slice(0, 39)}…` : text}”`;

function offTokens<Value>(
  used: readonly { screen: number; value: Value; use: Use }[],
  nearestTo: (value: Value) => { value: Value; isClose: boolean } | null,
): OffToken<Value>[] {
  const found = new Map<Value, OffToken<Value> | null>();
  for (const { screen, value, use } of used) {
    if (!found.has(value)) {
      const nearest = nearestTo(value);
      found.set(
        value,
        nearest && !nearest.isClose
          ? { value, nearest: nearest.value, uses: new Map(), total: 0 }
          : null,
      );
    }
    const off = found.get(value);
    if (off) {
      off.total += 1;
      off.uses.set(screen, [...(off.uses.get(screen) ?? []), use]);
    }
  }
  return [...found.values()].filter((off) => off !== null).sort((a, b) => b.total - a.total);
}

/** Colors of texts and boxes that the design's palette doesn't have. */
export function offPalette(
  screens: readonly PageAppearance[],
  { colors }: DesignTokens,
  distance: number,
): OffToken<string>[] {
  const used = screens.flatMap(({ texts, boxes }, screen) => [
    ...texts
      .filter(({ partOf }) => partOf === null)
      .flatMap(({ text, box, style, background }) =>
        style.color
          ? [
              {
                screen,
                value: style.color,
                looks: [style.color.slice(0, 7), flatten(style.color, background ?? WHITE)],
                use: { label: labelOf(text), box },
              },
            ]
          : [],
      ),
    ...boxes.flatMap(({ fill, selector, box }) =>
      fill ? [{ screen, value: fill, looks: looksOf(fill), use: { label: selector, box } }] : [],
    ),
  ]);
  // The same color may look different on other backgrounds: any of its looks will do.
  const looks = new Map<string, Set<string>>();
  for (const { value, looks: here } of used) {
    const known = looks.get(value) ?? new Set();
    for (const look of here) {
      known.add(look);
    }
    looks.set(value, known);
  }
  return offTokens(used, (value) => {
    const [nearest] = colors
      .map((color) => ({
        value: color,
        away: Math.min(...[...(looks.get(value) ?? [])].map((look) => colorDistance(look, color))),
      }))
      .sort((a, b) => a.away - b.away);
    return nearest ? { value: nearest.value, isClose: nearest.away <= distance } : null;
  });
}

/** Font sizes of the store that the design's type scale doesn't have. */
export function offScale(
  screens: readonly PageAppearance[],
  { fontSizes }: DesignTokens,
  sizePx: number,
): OffToken<number>[] {
  const used = screens.flatMap(({ texts }, screen) =>
    texts
      .filter(({ partOf }) => partOf === null)
      .map(({ text, box, style }) => ({
        screen,
        value: Math.round(style.fontSize * 10) / 10,
        use: { label: labelOf(text), box },
      })),
  );
  return offTokens(used, (value) => {
    const [nearest] = [...fontSizes].sort((a, b) => Math.abs(a - value) - Math.abs(b - value));
    return nearest === undefined
      ? null
      : { value: nearest, isClose: Math.abs(nearest - value) <= sizePx };
  });
}
