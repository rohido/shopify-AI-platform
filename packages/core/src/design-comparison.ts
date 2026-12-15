import { z } from 'zod';
import type { DesignBox, DesignShadow, DesignTextStyle } from './design.js';
import { DESIGNED_PAGE_TYPES } from './design-references.js';
import { type Box, boxSchema } from './ui-models.js';

/**
 * What a page looks like and how it differs from its reference design (P10-03, D-085). The page side
 * is measured in the browser (`@qa/browser`), the differences are worked out by `@qa/engine` and
 * stored with the capture.
 */

/** How a box is painted, in a design and on a page alike. */
export interface PaintedBox {
  box: DesignBox;
  /** Its solid color; null when it has none (transparent, a gradient, a picture). */
  fill: string | null;
  gradient: boolean;
  stroke: { color: string; weight: number } | null;
  /** One radius for all corners, or top-left, top-right, bottom-right, bottom-left (px). */
  radius: number | [number, number, number, number] | null;
  shadows: DesignShadow[];
}

/** A text a shopper sees on a page. */
export interface PageText {
  selector: string;
  /** As shown: letter case applied, spaces collapsed. */
  text: string;
  /** Around the letters, not their element (CSS px of the document). */
  box: Box;
  lines: number;
  style: Omit<DesignTextStyle, 'textCase'>;
  /** The color behind it; null over a picture, a video or a gradient. */
  background: string | null;
  /** The painted box around it, an index into `boxes`; null when it stands on the page itself. */
  paintedBy: number | null;
  /** Heading level (1–6). */
  heading: number | null;
  /** Inside a link, a button or a field. */
  interactive: boolean;
  /** Keeps its place while the page scrolls (chat buttons, bars). */
  floating: boolean;
  /** For a part of a longer text, like a link in a sentence: the longer text's index. */
  partOf: number | null;
}

export interface PageAppearance {
  texts: PageText[];
  boxes: (PaintedBox & { selector: string })[];
  /** Photos, videos and background pictures. */
  pictures: { selector: string; box: Box }[];
}

/**
 * Rows of the page that show rows of its design. A page is rarely as tall as its design: a longer
 * text or another product moves everything below it, so each part is laid where the page has it.
 */
export interface RowBand {
  /** The page's rows: from here, this many (CSS px). */
  top: number;
  height: number;
  /** The design's row shown in the first of them. */
  from: number;
}

export const DESIGN_ASPECTS = [
  'TYPOGRAPHY',
  'COLORS',
  'BOXES',
  'PLACEMENT',
  'PICTURES',
  'MISSING',
  'ADDITIONAL',
  /** An uploaded screenshot as a whole, by its pixels. */
  'SCREENSHOT',
] as const;
export type DesignAspect = (typeof DESIGN_ASPECTS)[number];

const designDifferenceSchema = z.object({
  aspect: z.enum(DESIGN_ASPECTS),
  /** What differs in the same way, the first few. */
  elements: z.array(
    z.object({
      /** Its words, or what it is (“Picture, 320 × 400 px”). */
      label: z.string(),
      selector: z.string().nullable(),
      /** On the page; null when it isn't there. */
      box: boxSchema.nullable(),
      /** In the design, moved along with the rows of its picture (see `picture`). */
      designBox: boxSchema.nullable(),
    }),
  ),
  /** How many elements there are. */
  total: z.number().int(),
  changes: z.array(z.object({ property: z.string(), design: z.string(), page: z.string() })),
});
export type DesignDifference = z.infer<typeof designDifferenceSchema>;
export type DesignElement = DesignDifference['elements'][number];
export type DesignChange = DesignDifference['changes'][number];

/** Elements named before the rest is only counted. */
const NAMED = 3;

/** What a difference is about, in a few words: “Shop”, “About”, “Contact” and 2 more. */
export function nameDifference({ elements, total }: DesignDifference): string {
  const counts = new Map<string, number>();
  for (const { label } of elements) {
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const named = [...counts].slice(0, NAMED);
  const left = total - named.reduce((sum, [, count]) => sum + count, 0);
  const names = named.map(([label, count]) => (count > 1 ? `${label} × ${count}` : label));
  return `${names.join(', ')}${left > 0 ? ` and ${left} more` : ''}`;
}

/** One page at one screen size next to its reference design, as stored with the capture. */
export const designComparisonSchema = z.object({
  reference: z.object({
    /** A frame's layers are compared one by one; a screenshot, or a frame without texts, as a picture. */
    kind: z.enum(['FRAME', 'SCREENSHOT']),
    name: z.string(),
    pageType: z.enum(DESIGNED_PAGE_TYPES),
    width: z.number(),
    height: z.number(),
  }),
  /** Why they couldn't be compared this time: the page or the design's picture wasn't there. */
  problem: z.string().nullable(),
  /** How many of the design's texts the page has; null for a screenshot, which has none to read. */
  texts: z.object({ found: z.number().int(), of: z.number().int() }).nullable(),
  /** False when the page has too little of the design to say what differs. */
  alike: z.boolean(),
  differences: z.array(designDifferenceSchema),
  /** The design laid over the page: its rows moved to where the page shows them. */
  picture: z
    .object({
      /** Share of the compared pixels that differ (0–1): photos and dynamic content included. */
      changedRatio: z.number(),
      /** Share of the page that could be compared: masked areas and rows without a design aren't. */
      comparedRatio: z.number(),
      width: z.number().int(),
      height: z.number().int(),
    })
    .nullable(),
});
export type DesignComparison = z.infer<typeof designComparisonSchema>;
