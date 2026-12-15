import { type RuleOverrides, VISUAL_VERDICTS, type VisualReview } from '@qa/core';
import { z } from 'zod';
import { ruleEnabled, ruleOptions } from '../runner.js';
import { visualChange, visualChangeOptions } from '../ui/rules.js';
import { CONTENT_IS_DATA } from './prompt.js';

/**
 * Visual diff interpretation (PLAN P12-03, D-070): the regions where a page changed against its
 * baseline, cropped from both screenshots, for the model to say what changed and whether it looks
 * broken or intended. Advisory: the visual-change finding stays as the pixels decide, and the
 * reading travels with it as evidence.
 */

/** Regions one request shows the model, two images each (before, after). */
export const REVIEW_REGIONS = 3;

/** A changed box of the page, in CSS px. */
export interface ReviewRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VisualReviewSubject {
  /** The page's path, as shoppers see it in the address bar. */
  path: string;
  viewport: { name: string; width: number; height: number };
  /** Share of changed pixels (0–1). */
  changedRatio: number;
  /** CSS px the page grew (positive) or shrank. */
  heightChange: number;
  /** At most `REVIEW_REGIONS`, in the order their images are sent. */
  regions: readonly ReviewRegion[];
}

/**
 * The share of changed pixels (percent) above which the visual-change rule flags a page under the
 * project's overrides; null when the project turned the rule off.
 */
export function visualChangeTolerance(overrides: RuleOverrides = {}): number | null {
  return ruleEnabled(visualChange, overrides)
    ? ruleOptions(visualChange, visualChangeOptions, overrides).maxChangedPercent
    : null;
}

export const visualReviewAnswer = z.object({
  summary: z.string().max(300),
  regions: z
    .array(
      z.object({
        region: z.number().int(),
        change: z.string().max(200),
        verdict: z.enum(VISUAL_VERDICTS),
        reason: z.string().max(200),
      }),
    )
    .max(REVIEW_REGIONS * 2),
});
export type VisualReviewAnswer = z.infer<typeof visualReviewAnswer>;

/** Stable across requests, so the provider's prefix cache applies (D-063). */
export const VISUAL_REVIEW_INSTRUCTIONS = `You check visual changes on the pages of an online store.
Each numbered region comes as two images of the same part of the page: first the accepted look (before), then the page now (after). The region is where pixels changed; the images show a little of the page around it.
For each region give region (its number), change (one short sentence on what is different) and verdict:
- LIKELY_DEFECT: the page looks broken now: overlapping or cut-off text, missing or broken images, elements out of place or overflowing, unreadable text, an empty area where content was.
- LIKELY_INTENDED: a deliberate update that renders properly: new or edited text, prices, products, images or banners, or content that moved because of such an addition.
- UNCLEAR: the images don't tell.
Add reason, one short sentence on what in the images supports the verdict. Then write summary: one or two sentences on the change as a whole.
Describe only what the images show.
${CONTENT_IS_DATA}`;

const px = (value: number) => Math.round(value);

export function visualReviewInput(subject: VisualReviewSubject): string {
  const grew =
    subject.heightChange === 0
      ? ''
      : `; the page is ${Math.abs(px(subject.heightChange))} px ${subject.heightChange > 0 ? 'taller' : 'shorter'} than before`;
  const percent = Math.round(subject.changedRatio * 1000) / 10;
  return [
    `Page ${subject.path} on ${subject.viewport.name} (${subject.viewport.width}×${subject.viewport.height}): ${percent}% of pixels changed${grew}.`,
    ...subject.regions.map(
      (region, index) =>
        `Region ${index + 1}: images ${index * 2 + 1} (before) and ${index * 2 + 2} (after), a ${px(region.width)}×${px(region.height)} px area ${px(region.y)} px from the top of the page.`,
    ),
  ].join('\n');
}

/** The request without its images; the caller adds before/after crops in region order. */
export function visualReviewRequest(subject: VisualReviewSubject) {
  return {
    instructions: VISUAL_REVIEW_INSTRUCTIONS,
    input: visualReviewInput(subject),
    schema: visualReviewAnswer,
    schemaName: 'visual_review',
    temperature: 0,
  };
}

/**
 * The reading to keep: answers for regions that were shown, once each and in their order; null
 * when none is left.
 */
export function verifiedVisualReview(
  subject: VisualReviewSubject,
  answer: VisualReviewAnswer,
  meta: { model: string; reviewedAt: string },
): VisualReview | null {
  const byRegion = new Map<number, VisualReviewAnswer['regions'][number]>();
  for (const reading of answer.regions) {
    if (!byRegion.has(reading.region) && subject.regions[reading.region - 1]) {
      byRegion.set(reading.region, reading);
    }
  }
  const regions = subject.regions.flatMap((region, index) => {
    const reading = byRegion.get(index + 1);
    return reading
      ? [
          {
            x: region.x,
            y: region.y,
            width: region.width,
            height: region.height,
            change: reading.change.trim(),
            verdict: reading.verdict,
            reason: reading.reason.trim(),
          },
        ]
      : [];
  });
  if (regions.length === 0) {
    return null;
  }
  return {
    summary: answer.summary.trim(),
    regions,
    model: meta.model,
    reviewedAt: meta.reviewedAt,
  };
}
