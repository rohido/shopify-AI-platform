import { z } from 'zod';

/**
 * Layout facts measured in a real browser for one page × viewport (P5-04). Produced by
 * `@qa/browser`, stored with the capture, judged by the UI rules in `@qa/engine`.
 */
export const boxSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type Box = z.infer<typeof boxSchema>;

export const elementFactSchema = z.object({
  /** Short CSS path for evidence (id, or tag.class chain). */
  selector: z.string(),
  tag: z.string(),
  text: z.string(),
  /** Document coordinates in CSS pixels (matches the full-page screenshot). */
  box: boxSchema,
});
export type ElementFact = z.infer<typeof elementFactSchema>;

export const imageFactSchema = elementFactSchema.extend({
  src: z.string(),
  /** Pixel size of the image file (not the srcset density-corrected value). */
  naturalWidth: z.number(),
  naturalHeight: z.number(),
  /** Offers the browser several files (srcset or <picture>): it picks, and may reuse a cached one. */
  responsive: z.boolean().default(false),
  objectFit: z.string(),
  broken: z.boolean(),
  /** The browser knows how much room it takes before the file has come. */
  hasDimensions: z.boolean(),
  /** Of a product the store suggests on this visit; the next one suggests others. */
  suggested: z.boolean().default(false),
  overflowsContainer: z.boolean(),
});
export type ImageFact = z.infer<typeof imageFactSchema>;

export const layoutFactsSchema = z.object({
  viewport: z.object({ width: z.number(), height: z.number(), dpr: z.number() }),
  scrollWidth: z.number(),
  scrollHeight: z.number(),
  /** Outermost visible elements extending past the right edge (not fixed, not in a scroll/clip box). */
  overflowing: z.array(
    elementFactSchema.extend({ overflowPx: z.number(), partlyVisible: z.boolean() }),
  ),
  /** Controls whose centre is covered by another control. */
  obscuredControls: z.array(z.object({ control: elementFactSchema, coveredBy: elementFactSchema })),
  /** Text cut off by its box without an ellipsis or line clamp. */
  clippedText: z.array(elementFactSchema),
  /** Mobile viewports only: controls smaller than 24 × 24 CSS px (inline text links exempt). */
  smallTargets: z.array(elementFactSchema),
  /** Mobile viewports only: visible text under 12 px. */
  smallText: z.array(elementFactSchema.extend({ fontSize: z.number() })),
  images: z.array(imageFactSchema),
  /** Where the page changes by itself (carousels, timers, videos, what the project leaves out): not compared. */
  masks: z.array(boxSchema).default([]),
  /** The way the page was laid out and photographed; pictures taken in different ways don't compare. */
  captureVersion: z.number().int().default(1),
});
export type LayoutFacts = z.infer<typeof layoutFactsSchema>;
