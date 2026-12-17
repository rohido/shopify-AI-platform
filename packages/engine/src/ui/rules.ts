import {
  type Box,
  type EvidenceItem,
  evidenceList,
  type VisualReview,
  type VisualVerdict,
} from '@qa/core';
import { z } from 'zod';
import { pathOf, plural } from '../rules/helpers.js';
import type { Finding, Rule, RuleMeta } from '../types.js';
import { defineRule } from '../types.js';
import type { UiAuditInput, UiCapture } from './types.js';

const MOBILE_WIDTH = 600;
const MAX_BOXES = 20;
const ui = { module: 'UI', category: 'UI', scope: 'PAGE' } as const;

export const isMobile = (capture: UiCapture): boolean => capture.viewport.width < MOBILE_WIDTH;
export const captureKey = (capture: UiCapture): string =>
  `${capture.pageUrl} @${capture.viewport.name}`;

interface Flagged {
  detail: string;
  items: { label: string; box: Box }[];
}

/** The capture's screenshot with elements outlined; nothing when none was stored. */
export function screenshotEvidence(capture: UiCapture, items: Flagged['items']): EvidenceItem[] {
  const shot = capture.screenshot;
  return shot
    ? [
        {
          kind: 'screenshot',
          label: `${capture.viewport.name} · ${capture.viewport.width}×${capture.viewport.height}`,
          testRunId: capture.testRunId,
          captureId: capture.id,
          width: shot.width,
          height: shot.height,
          boxes: items
            .filter((item) => item.box.y < shot.height)
            .slice(0, MAX_BOXES)
            .map((item) => ({ ...item.box, label: item.label })),
        },
      ]
    : [];
}

/** Screenshot with the flagged elements outlined, plus the element list. */
function captureEvidence(capture: UiCapture, flagged: Flagged): EvidenceItem[] {
  return [
    ...screenshotEvidence(capture, flagged.items),
    evidenceList(
      'Elements',
      flagged.items.map((item) => item.label),
    ),
  ];
}

/**
 * A rule judged per page × viewport: one issue per capture listing the affected elements (a page
 * with 30 tiny icons is one issue, not 30). Every rendered capture is reported as checked.
 */
function captureRule<Options = undefined>(
  spec: Omit<RuleMeta, 'module' | 'category' | 'scope'> & {
    mobileOnly?: boolean;
    options?: z.ZodType<Options>;
    check: (capture: UiCapture, options: Options) => Flagged | null;
  },
): Rule<UiAuditInput> {
  const { mobileOnly, check, ...meta } = spec;
  return defineRule<UiAuditInput, Options>({
    ...ui,
    ...meta,
    evaluate(input, options) {
      const captures = input.captures.filter(
        (capture) => capture.layout !== null && (!mobileOnly || isMobile(capture)),
      );
      const findings: Finding[] = [];
      for (const capture of captures) {
        const flagged = check(capture, options);
        if (flagged) {
          findings.push({
            entityKey: captureKey(capture),
            pageUrl: capture.pageUrl,
            title: `${meta.title} — ${pathOf(capture.pageUrl)} (${capture.viewport.name})`,
            detail: flagged.detail,
            evidence: captureEvidence(capture, flagged),
          });
        }
      }
      return { applicable: captures.length, findings, checked: captures.map(captureKey) };
    },
  });
}

const describe = (item: { selector: string; text: string }) =>
  item.text ? `${item.selector} “${item.text.slice(0, 40)}”` : item.selector;

// ---------- layout ----------

export const horizontalScroll = captureRule({
  id: 'ui.layout.horizontal_scroll',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Page scrolls sideways',
  description:
    'Content wider than the screen makes the whole page scroll horizontally — on phones it looks broken and hides the edges of the layout.',
  recommendation:
    'Constrain the listed elements (max-width: 100%, flexible widths, wrapping) so nothing is wider than the screen.',
  check: (capture) => {
    const layout = capture.layout;
    if (!layout || layout.scrollWidth <= capture.viewport.width + 2) {
      return null;
    }
    return {
      detail: `Page is ${layout.scrollWidth}px wide on a ${capture.viewport.width}px screen`,
      items: layout.overflowing.map((item) => ({
        label: `${describe(item)} +${item.overflowPx}px`,
        box: item.box,
      })),
    };
  },
});

export const contentCutOff = captureRule({
  id: 'ui.layout.content_cut_off',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Content cut off at the screen edge',
  description:
    'Elements run past the right edge but the page can’t scroll there, so part of them is invisible. Off-canvas menus that sit fully outside the screen are ignored.',
  recommendation: 'Make the listed elements fit the screen width.',
  check: (capture) => {
    const layout = capture.layout;
    if (!layout || layout.scrollWidth > capture.viewport.width + 2) {
      return null;
    }
    const cut = layout.overflowing.filter((item) => item.partlyVisible);
    return cut.length === 0
      ? null
      : {
          detail: plural(cut.length, 'element'),
          items: cut.map((item) => ({
            label: `${describe(item)} +${item.overflowPx}px`,
            box: item.box,
          })),
        };
  },
});

export const obscuredControls = captureRule({
  id: 'ui.layout.obscured_controls',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Buttons or links covered by other controls',
  description:
    'A control sits on top of another one, so tapping the covered control hits the wrong target (verified by hit-testing its centre).',
  recommendation: 'Fix the positioning or stacking so every control can be reached.',
  check: (capture) => {
    const list = capture.layout?.obscuredControls ?? [];
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'control'),
          items: list.map((pair) => ({
            label: `${describe(pair.control)} covered by ${describe(pair.coveredBy)}`,
            box: pair.control.box,
          })),
        };
  },
});

export const clippedText = captureRule({
  id: 'ui.text.clipped',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Text cut off by its box',
  description:
    'Text overflows a box that hides the overflow, without an ellipsis or line clamp — words simply disappear.',
  recommendation: 'Let the box grow with its text, or truncate deliberately with an ellipsis.',
  check: (capture) => {
    const list = capture.layout?.clippedText ?? [];
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'element'),
          items: list.map((item) => ({ label: describe(item), box: item.box })),
        };
  },
});

// ---------- mobile ----------

export const smallTapTargets = captureRule({
  id: 'ui.mobile.tap_targets',
  severity: 'LOW',
  findingType: 'WARNING',
  mobileOnly: true,
  title: 'Tap targets too small on mobile',
  description:
    'Controls smaller than 24 × 24 px are hard to tap accurately (WCAG 2.2 target size minimum). Links inside sentences are exempt.',
  recommendation:
    'Give icons and small links at least 24 × 24 px of tappable area (padding counts).',
  check: (capture) => {
    const list = capture.layout?.smallTargets ?? [];
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'control'),
          items: list.map((item) => ({
            label: `${describe(item)} ${item.box.width}×${item.box.height}px`,
            box: item.box,
          })),
        };
  },
});

export const smallText = captureRule<{ minFontPx: number }>({
  id: 'ui.mobile.small_text',
  severity: 'LOW',
  findingType: 'WARNING',
  mobileOnly: true,
  title: 'Text too small on mobile',
  description: 'Text under 12 px is hard to read on a phone without zooming.',
  recommendation: 'Use at least 12 px (ideally 16 px for body copy) on mobile.',
  options: z.object({ minFontPx: z.number().min(8).max(12).default(12) }),
  check: (capture, { minFontPx }) => {
    const list = (capture.layout?.smallText ?? []).filter((item) => item.fontSize < minFontPx);
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'text element'),
          items: list.map((item) => ({
            label: `${describe(item)} ${item.fontSize}px`,
            box: item.box,
          })),
        };
  },
});

// ---------- images ----------

const isVector = (src: string) => /\.svg(\?|$)|^data:image\/svg/i.test(src);

export const brokenImages = captureRule({
  id: 'ui.image.broken',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Images fail to load',
  description:
    'The browser couldn’t load these images: shoppers see an empty box or a broken icon.',
  recommendation: 'Fix or replace the image URLs.',
  check: (capture) => {
    const list = (capture.layout?.images ?? []).filter((image) => image.broken);
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'image'),
          items: list.map((image) => ({ label: image.src || image.selector, box: image.box })),
        };
  },
});

export const distortedImages = captureRule<{ tolerance: number }>({
  id: 'ui.image.distorted',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Images stretched or squashed',
  description:
    'The image is drawn at a different shape than the file (object-fit: fill), so products look stretched.',
  recommendation: 'Keep the aspect ratio (height: auto, or object-fit: cover/contain).',
  options: z.object({ tolerance: z.number().min(0.01).max(0.5).default(0.03) }),
  check: (capture, { tolerance }) => {
    const list = (capture.layout?.images ?? []).filter((image) => {
      if (
        image.broken ||
        image.naturalWidth === 0 ||
        image.naturalHeight === 0 ||
        isVector(image.src)
      ) {
        return false;
      }
      if (
        (image.objectFit !== 'fill' && image.objectFit !== '') ||
        image.box.width < 32 ||
        image.box.height < 32
      ) {
        return false;
      }
      const natural = image.naturalWidth / image.naturalHeight;
      const drawn = image.box.width / image.box.height;
      return Math.abs(drawn - natural) / natural > tolerance;
    });
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'image'),
          items: list.map((image) => ({
            label: `${image.src || image.selector} — file ${image.naturalWidth}×${image.naturalHeight}, shown ${image.box.width}×${image.box.height}`,
            box: image.box,
          })),
        };
  },
});

/** Without those of suggested products: gone on the next visit, they would count as fixed. */
const ownImages = (capture: UiCapture) =>
  (capture.layout?.images ?? []).filter(({ suggested }) => !suggested);

export const upscaledImages = captureRule<{ tolerance: number }>({
  id: 'ui.image.upscaled',
  severity: 'LOW',
  findingType: 'WARNING',
  confidence: 0.8,
  title: 'Images shown larger than their file (blurry)',
  description:
    'The image file has fewer pixels than the screen draws (device pixel ratio included), so it looks soft or pixelated.',
  recommendation: 'Serve larger images (or a srcset with bigger candidates) for this placement.',
  // Nobody sees that a picture has three quarters of the pixels a screen could draw (Lighthouse's limit, too).
  options: z.object({ tolerance: z.number().min(0).max(1).default(0.33) }),
  check: (capture, { tolerance }) => {
    const dpr = capture.layout?.viewport.dpr ?? 1;
    const list = ownImages(capture).filter((image) => {
      if (image.broken || image.naturalWidth === 0 || isVector(image.src) || image.box.width < 64) {
        return false;
      }
      const sx = image.box.width / image.naturalWidth;
      const sy = image.box.height / image.naturalHeight;
      const scale =
        image.objectFit === 'contain' || image.objectFit === 'scale-down'
          ? Math.min(sx, sy)
          : Math.max(sx, sy);
      return scale * dpr > 1 + tolerance;
    });
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'image'),
          items: list.map((image) => ({
            label: `${image.src || image.selector} — file ${image.naturalWidth}×${image.naturalHeight}px, needs ${Math.ceil(image.box.width * dpr)}×${Math.ceil(image.box.height * dpr)}px`,
            box: image.box,
          })),
        };
  },
});

/** Files smaller than this aren't worth resizing for (a few kilobytes at most). */
const MIN_OVERSIZED_WIDTH = 800;

export const imagesOversizedDelivery = captureRule({
  id: 'ui.image.oversized_delivery',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  confidence: 0.8,
  title: 'Images downloaded much larger than shown',
  description:
    'The page offers one image file with several times the pixels its slot draws (device pixel ratio included), and no smaller alternative, so every device downloads it — wasting data and slowing the page, especially on phones (P8-04).',
  recommendation:
    'Request the size the slot needs: in Liquid, `image_url: width:` matching the slot plus a `srcset` and `sizes` so phones get small files. Shopify’s CDN already serves WebP/AVIF to browsers that support them, so converting files yourself isn’t needed.',
  options: z.object({ factor: z.number().min(1.5).max(10).default(2) }),
  check: (capture, { factor }) => {
    const dpr = capture.layout?.viewport.dpr ?? 1;
    const list = ownImages(capture).filter((image) => {
      // Responsive images offer smaller files: the browser picked (or reused a cached) bigger one.
      if (
        image.broken ||
        image.responsive ||
        image.naturalWidth < MIN_OVERSIZED_WIDTH ||
        isVector(image.src) ||
        image.box.width < 64 ||
        image.box.height < 1
      ) {
        return false;
      }
      const sx = image.box.width / image.naturalWidth;
      const sy = image.box.height / image.naturalHeight;
      // How much of the file the slot uses, as in ui.image.upscaled.
      const scale =
        image.objectFit === 'contain' || image.objectFit === 'scale-down'
          ? Math.min(sx, sy)
          : Math.max(sx, sy);
      return scale * dpr * factor <= 1;
    });
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'image'),
          items: list.map((image) => ({
            label: `${image.src || image.selector} — file ${image.naturalWidth}×${image.naturalHeight}px for a ${Math.ceil(image.box.width * dpr)}×${Math.ceil(image.box.height * dpr)}px slot`,
            box: image.box,
          })),
        };
  },
});

export const imagesWithoutDimensions = captureRule({
  id: 'ui.image.missing_dimensions',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Images without width and height',
  description:
    'Without width/height, an aspect-ratio or a box of their own size the browser can’t reserve space, so content jumps while images load (layout shift).',
  recommendation: 'Add width and height attributes (or CSS aspect-ratio) to the images.',
  check: (capture) => {
    const list = (capture.layout?.images ?? []).filter(
      (image) => !image.hasDimensions && !image.broken,
    );
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'image'),
          items: list.map((image) => ({ label: image.src || image.selector, box: image.box })),
        };
  },
});

export const imagesOverflowContainer = captureRule({
  id: 'ui.image.overflows_container',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Images spill out of their container',
  description: 'The image is larger than the box that holds it and overlaps neighbouring content.',
  recommendation: 'Constrain the image to its container (max-width: 100%) or crop it deliberately.',
  check: (capture) => {
    const list = (capture.layout?.images ?? []).filter((image) => image.overflowsContainer);
    return list.length === 0
      ? null
      : {
          detail: plural(list.length, 'image'),
          items: list.map((image) => ({ label: image.src || image.selector, box: image.box })),
        };
  },
});

// ---------- coverage ----------

export const captureFailed = defineRule<UiAuditInput>({
  ...ui,
  id: 'ui.capture.failed',
  severity: 'INFO',
  findingType: 'INFO',
  title: 'Page could not be rendered',
  description: 'The browser couldn’t load this page in time, so its UI checks were skipped.',
  recommendation: 'Check that the page loads reliably; the next audit retries it.',
  evaluate(input) {
    const failed = input.captures.filter((capture) => capture.layout === null);
    return {
      applicable: input.captures.length,
      checked: input.captures.map(captureKey),
      findings: failed.map((capture) => ({
        entityKey: captureKey(capture),
        pageUrl: capture.pageUrl,
        title: `Page could not be rendered — ${pathOf(capture.pageUrl)} (${capture.viewport.name})`,
        detail: capture.error ?? 'Unknown error',
        evidence: [{ kind: 'text', label: 'Error', value: capture.error ?? 'Unknown error' }],
      })),
    };
  },
});

// ---------- visual regression (P5-05) ----------

/** Share of changed pixels (percent) a page may differ from its baseline; projects can tune it. */
export const visualChangeOptions = z.object({
  maxChangedPercent: z.number().min(0.01).max(50).default(1),
});

const VERDICT_WORDS: Record<VisualVerdict, string> = {
  LIKELY_DEFECT: 'looks broken',
  LIKELY_INTENDED: 'looks intended',
  UNCLEAR: 'unclear',
};

/** The AI's reading of the change (P12-03, D-070): advisory, next to what the pixels say. */
const readingEvidence = (review: VisualReview): EvidenceItem => ({
  kind: 'list',
  label: `AI reading (advisory · ${review.model})`,
  items: [
    review.summary,
    ...review.regions.map(
      (region, index) =>
        `Region ${index + 1} — ${VERDICT_WORDS[region.verdict]}: ${region.change} ${region.reason}`,
    ),
  ],
});

export const visualChange = defineRule<UiAuditInput, { maxChangedPercent: number }>({
  ...ui,
  id: 'ui.visual.changed',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Page looks different from its baseline',
  description:
    'The screenshot differs from the accepted baseline beyond the tolerance. Carousels, timers and embeds are masked; anti-aliasing is tolerated. Intended redesigns are accepted as the new baseline.',
  recommendation: 'Review the diff: fix the regression, or accept the new look as the baseline.',
  options: visualChangeOptions,
  evaluate(input, { maxChangedPercent }) {
    const compared = input.captures.filter(
      (capture) => capture.visual !== null && capture.layout !== null,
    );
    const findings: Finding[] = [];
    for (const capture of compared) {
      const visual = capture.visual;
      if (!visual || visual.changedRatio * 100 <= maxChangedPercent) {
        continue;
      }
      const percent = Math.round(visual.changedRatio * 1000) / 10;
      findings.push({
        entityKey: captureKey(capture),
        pageUrl: capture.pageUrl,
        title: `Page looks different from its baseline — ${pathOf(capture.pageUrl)} (${capture.viewport.name})`,
        detail: `${percent}% of pixels changed (tolerance ${maxChangedPercent}%)`,
        evidence: [
          {
            kind: 'visual_diff',
            label: `${capture.viewport.name} · ${capture.viewport.width}×${capture.viewport.height}`,
            testRunId: capture.testRunId,
            captureId: capture.id,
            baselineTestRunId: visual.baselineTestRunId,
            baselineCaptureId: visual.baselineCaptureId,
            changedRatio: visual.changedRatio,
          },
          ...(visual.review ? [readingEvidence(visual.review)] : []),
        ],
      });
    }
    return { applicable: compared.length, findings, checked: compared.map(captureKey) };
  },
});
