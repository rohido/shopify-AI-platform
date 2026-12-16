import {
  type DesignDifference,
  type EvidenceItem,
  MAX_EVIDENCE_ITEMS,
  nameDifference,
  type PageAppearance,
} from '@qa/core';
import { z } from 'zod';
import type { DesignFacts } from '../design/compare.js';
import {
  additionalDifferences,
  boxDifferences,
  colorDifferences,
  missingDifferences,
  pictureDifferences,
  placementDifferences,
  typographyDifferences,
} from '../design/differences.js';
import {
  type DesignTokens,
  isStyleGuide,
  type OffToken,
  offPalette,
  offScale,
} from '../design/tokens.js';
import { pathOf, plural } from '../rules/helpers.js';
import { ruleEnabled, ruleOptions } from '../runner.js';
import { defineRule, type Finding, type Rule, type RuleMeta, type RuleOutcome } from '../types.js';
import { captureKey, screenshotEvidence } from './rules.js';
import type { UiAuditInput, UiCapture, UiDesign } from './types.js';

/**
 * The live page against its reference design (P10-03, D-085), per page × viewport: each aspect is a
 * rule with its own tolerances. Audits without designs have nothing to judge here.
 */

const ui = { module: 'UI', category: 'UI' } as const;

/** A project's tuning of the rules. */
type Overrides = Parameters<typeof ruleEnabled>[1];

/** Colors and sizes named in a finding's one line. */
const NAMED = 3;

const percentOf = (ratio: number) => Math.round(ratio * 1000) / 10;

type Compared = UiCapture & { design: UiDesign };

/** Not compared at all, and nothing may be concluded from it. */
const NOT_COMPARED: RuleOutcome = { applicable: 0, findings: [], partial: true };

const rendered = (input: UiAuditInput) => input.captures.filter(({ layout }) => layout !== null);
const isCompared = (capture: UiCapture): capture is Compared => !!capture.design;

/**
 * What an audit settles: pages that were compared, and pages that have no such reference (any
 * more), whose earlier differences are no longer differences from anything.
 */
const settled = (input: UiAuditInput, couldJudge: (design: UiDesign) => boolean): string[] =>
  rendered(input)
    .filter((capture) => !isCompared(capture) || couldJudge(capture.design))
    .map(captureKey);

const isFrame = ({ comparison }: UiDesign) => comparison.reference.kind === 'FRAME';

function evidenceOf(capture: Compared, differences: readonly DesignDifference[]): EvidenceItem[] {
  const { reference, picture } = capture.design.comparison;
  const rows = differences.flatMap((difference) =>
    difference.changes.map(({ property, design, page }) => [
      nameDifference(difference),
      property,
      design,
      page,
    ]),
  );
  const marks = differences.flatMap(({ elements, changes }) =>
    elements.flatMap(({ label, box, designBox }) => {
      // What is missing is marked where it should be.
      const place = box ?? designBox;
      const what = changes
        .map(({ property, design, page }) => `${property}: ${design} → ${page}`)
        .join(', ');
      return place ? [{ label: `${label} ${what}`, box: place }] : [];
    }),
  );
  return [
    ...screenshotEvidence(capture, marks),
    {
      kind: 'table',
      label: `Compared with “${reference.name}”`,
      columns: ['Where', 'What', 'Design', 'Page'],
      rows: rows.slice(0, MAX_EVIDENCE_ITEMS),
      ...(rows.length > MAX_EVIDENCE_ITEMS ? { total: rows.length } : {}),
    },
    ...(picture ? [designDiff(capture, picture.changedRatio)] : []),
  ];
}

const designDiff = (capture: Compared, changedRatio: number): EvidenceItem => ({
  kind: 'design_diff',
  label: `${capture.design.comparison.reference.name} · ${capture.viewport.name} ${capture.viewport.width}×${capture.viewport.height}`,
  testRunId: capture.testRunId,
  captureId: capture.id,
  changedRatio,
});

interface Aspect {
  rule: Rule<UiAuditInput>;
  differences(facts: DesignFacts, overrides: Overrides): DesignDifference[];
}

/** One aspect of the comparison with a frame: a finding per capture with everything that differs. */
function aspect<Options>(
  spec: Omit<RuleMeta, 'module' | 'category' | 'scope'> & {
    options: z.ZodType<Options>;
    /** What the elements are called in the finding's one line. */
    noun: string;
    find(facts: DesignFacts, options: Options): DesignDifference[];
  },
): Aspect {
  const { noun, find, options: schema, ...meta } = spec;
  const rule = defineRule<UiAuditInput, Options>({
    ...ui,
    ...meta,
    scope: 'PAGE',
    options: schema,
    evaluate(input, options) {
      if (!input.design) {
        return NOT_COMPARED;
      }
      const compared = rendered(input)
        .filter(isCompared)
        .filter(({ design }) => design.facts?.alike);
      const findings = compared.flatMap((capture): Finding[] => {
        const differences = capture.design.facts ? find(capture.design.facts, options) : [];
        if (differences.length === 0) {
          return [];
        }
        const total = differences.reduce((sum, difference) => sum + difference.total, 0);
        const properties = [
          ...new Set(differences.flatMap(({ changes }) => changes.map(({ property }) => property))),
        ];
        return [
          {
            entityKey: captureKey(capture),
            pageUrl: capture.pageUrl,
            title: `${meta.title} — ${pathOf(capture.pageUrl)} (${capture.viewport.name})`,
            detail: `${plural(total, noun)}: ${properties.join(', ').toLowerCase()}`,
            evidence: evidenceOf(capture, differences),
          },
        ];
      });
      return {
        applicable: compared.length,
        findings,
        checked: settled(input, (design) => !isFrame(design) || design.facts?.alike === true),
      };
    },
  });
  return {
    rule,
    differences: (facts, overrides) =>
      ruleEnabled(rule, overrides) ? find(facts, ruleOptions(rule, schema, overrides)) : [],
  };
}

const none = z.object({});

const typography = aspect({
  id: 'ui.design.typography',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  confidence: 0.9,
  title: 'Text styles differ from the design',
  description:
    'These texts are in the design too, but with another font, size, weight, line height, spacing or letter case. Differences nobody sees are left out; the tolerances can be set.',
  recommendation:
    'Set the theme’s typography to what the design says (theme settings, or the section’s styles), or update the design if the store is right.',
  noun: 'text',
  options: z.object({
    sizePx: z.number().min(0).max(20).default(1),
    lineHeightPx: z.number().min(0).max(40).default(2),
    letterSpacingPx: z.number().min(0).max(10).default(0.5),
    weight: z.number().min(0).max(800).default(50),
  }),
  find: typographyDifferences,
});

const colors = aspect({
  id: 'ui.design.colors',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  confidence: 0.9,
  title: 'Colors differ from the design',
  description:
    'Texts or their backgrounds have another color than in the design, more than the eye overlooks (CIEDE2000 distance above the tolerance).',
  recommendation: 'Use the design’s colors in the theme’s color schemes, or update the design.',
  noun: 'element',
  options: z.object({ distance: z.number().min(0).max(50).default(3) }),
  find: colorDifferences,
});

const boxes = aspect({
  id: 'ui.design.boxes',
  severity: 'LOW',
  findingType: 'WARNING',
  confidence: 0.85,
  title: 'Buttons and boxes differ from the design',
  description:
    'Buttons, cards and fields have another size, corner radius, border or shadow than in the design.',
  recommendation: 'Adjust the theme’s button, card and input settings to the design.',
  noun: 'element',
  options: z.object({
    sizePx: z.number().min(0).max(100).default(6),
    radiusPx: z.number().min(0).max(50).default(2),
  }),
  find: boxDifferences,
});

const placement = aspect({
  id: 'ui.design.placement',
  severity: 'LOW',
  findingType: 'WARNING',
  confidence: 0.8,
  title: 'Elements are placed differently than in the design',
  description:
    'Elements sit further left or right than in the design, stand in another order, or have more or less space between them. How far down the page something is isn’t judged: that follows its content.',
  recommendation:
    'Check the section’s alignment, order and padding against the design. Where the design is outdated, update it.',
  noun: 'element',
  options: z.object({
    shiftPx: z.number().min(0).max(500).default(24),
    gapPx: z.number().min(0).max(500).default(24),
  }),
  find: placementDifferences,
});

const pictures = aspect({
  id: 'ui.design.pictures',
  severity: 'LOW',
  findingType: 'WARNING',
  confidence: 0.75,
  title: 'Pictures differ in size from the design',
  description:
    'A picture in the same place as in the design is drawn larger, smaller or in another shape.',
  recommendation: 'Set the section’s image ratio and height as designed.',
  noun: 'picture',
  options: z.object({ sizePercent: z.number().min(0).max(100).default(10) }),
  find: pictureDifferences,
});

const missing = aspect({
  id: 'ui.design.missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  confidence: 0.8,
  title: 'Parts of the design are missing on the page',
  description:
    'Texts, buttons or large pictures of the design aren’t on the page, or say something else. Prices, placeholders and what product cards say are left out: there the design only stands in for the store’s content.',
  recommendation: 'Add what is missing, or take it out of the design if it was dropped on purpose.',
  noun: 'element',
  options: none,
  find: missingDifferences,
});

const additional = aspect({
  id: 'ui.design.additional',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  confidence: 0.7,
  title: 'Page shows headings or buttons the design doesn’t have',
  description:
    'Headings and buttons on the part of the page the design covers, without a counterpart in it. They may come from an app or a section added later.',
  recommendation: 'Remove them if nobody asked for them, or add them to the design.',
  noun: 'element',
  options: none,
  find: additionalDifferences,
});

const ASPECTS: readonly Aspect[] = [
  missing,
  typography,
  colors,
  boxes,
  placement,
  pictures,
  additional,
];

export const designMissing = missing.rule;
export const designTypography = typography.rule;
export const designColors = colors.rule;
export const designBoxes = boxes.rule;
export const designPlacement = placement.rule;
export const designPictures = pictures.rule;
export const designAdditional = additional.rule;

/** Everything that differs, as the project's rules judge it; checks switched off say nothing. */
export const designDifferences = (facts: DesignFacts, overrides: Overrides): DesignDifference[] =>
  facts.alike ? ASPECTS.flatMap(({ differences }) => differences(facts, overrides)) : [];

// ---------- the reference itself ----------

export const designUnlike = defineRule<UiAuditInput>({
  ...ui,
  id: 'ui.design.unlike',
  scope: 'PAGE',
  severity: 'INFO',
  findingType: 'INFO',
  title: 'Page has little in common with its reference design',
  description:
    'Hardly any text of the design is on the page, so a comparison would only list everything. The frame may show another page, another language or a version that was never built.',
  recommendation: 'Choose the frame that shows this page, under Design.',
  evaluate(input) {
    if (!input.design) {
      return NOT_COMPARED;
    }
    const compared = rendered(input)
      .filter(isCompared)
      .filter(({ design }) => design.facts !== null);
    return {
      applicable: compared.length,
      checked: settled(input, (design) => !isFrame(design) || design.facts !== null),
      findings: compared.flatMap((capture): Finding[] => {
        const { facts, comparison } = capture.design;
        if (!facts || facts.alike) {
          return [];
        }
        return [
          {
            entityKey: captureKey(capture),
            pageUrl: capture.pageUrl,
            title: `Page has little in common with “${comparison.reference.name}” — ${pathOf(capture.pageUrl)} (${capture.viewport.name})`,
            detail: `${facts.texts.found} of ${plural(facts.texts.of, 'text')} found`,
            evidence: [
              {
                kind: 'list',
                label: 'In the design, not on the page',
                items: facts.missing
                  .slice(0, MAX_EVIDENCE_ITEMS)
                  .map(({ design }) => `“${design.text}”`),
                ...(facts.missing.length > MAX_EVIDENCE_ITEMS
                  ? { total: facts.missing.length }
                  : {}),
              },
              ...(comparison.picture ? [designDiff(capture, comparison.picture.changedRatio)] : []),
            ],
          },
        ];
      }),
    };
  },
});

/** Share of pixels (percent) a page may differ from an uploaded screenshot; projects can tune it. */
export const designScreenshotOptions = z.object({
  maxChangedPercent: z.number().min(0.1).max(100).default(15),
});

export const designScreenshot = defineRule<UiAuditInput, { maxChangedPercent: number }>({
  ...ui,
  id: 'ui.design.screenshot',
  scope: 'PAGE',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  confidence: 0.7,
  title: 'Page looks different from its reference screenshot',
  description:
    'The share of differing pixels is above the tolerance. The page is laid over the screenshot row by row first, so content that moved down doesn’t count; carousels, videos and the regions named in the settings are left out. Other photos and texts do count.',
  recommendation:
    'Open the comparison and look at what differs: fix the page, upload a newer screenshot, or raise the tolerance for pages with much changing content.',
  options: designScreenshotOptions,
  evaluate(input, { maxChangedPercent }) {
    if (!input.design) {
      return NOT_COMPARED;
    }
    const compared = rendered(input)
      .filter(isCompared)
      .filter(({ design }) => !isFrame(design) && design.comparison.picture !== null);
    return {
      applicable: compared.length,
      checked: settled(input, (design) => isFrame(design) || design.comparison.picture !== null),
      findings: compared.flatMap((capture): Finding[] => {
        const ratio = capture.design.comparison.picture?.changedRatio ?? 0;
        return ratio * 100 <= maxChangedPercent
          ? []
          : [
              {
                entityKey: captureKey(capture),
                pageUrl: capture.pageUrl,
                title: `Page looks different from its reference screenshot — ${pathOf(capture.pageUrl)} (${capture.viewport.name})`,
                detail: `${percentOf(ratio)}% of pixels differ (tolerance ${maxChangedPercent}%)`,
                evidence: [designDiff(capture, ratio)],
              },
            ];
      }),
    };
  },
});

/** What an uploaded screenshot says as a whole, next to the differences found in frames. */
export function screenshotDifferences(
  changedRatio: number,
  overrides: Overrides,
): DesignDifference[] {
  const { maxChangedPercent } = ruleOptions(designScreenshot, designScreenshotOptions, overrides);
  return !ruleEnabled(designScreenshot, overrides) || changedRatio * 100 <= maxChangedPercent
    ? []
    : [
        {
          aspect: 'SCREENSHOT',
          elements: [],
          total: 1,
          changes: [
            {
              property: 'Pixels',
              design: `up to ${maxChangedPercent}% may differ`,
              page: `${percentOf(changedRatio)}% differ`,
            },
          ],
        },
      ];
}

// ---------- the design's palette and type scale ----------

const MAX_LISTED = 20;

/** One finding for the whole store: a color or size off the design is one thing to fix. */
function offTokenOutcome<Value>(
  input: UiAuditInput,
  entityKey: string,
  minUses: number,
  texts: { title: string; noun: string; column: string; name(value: Value): string },
  find: (screens: readonly PageAppearance[], tokens: DesignTokens) => OffToken<Value>[],
): RuleOutcome {
  if (!input.design) {
    return NOT_COMPARED;
  }
  const { tokens } = input.design;
  if (!tokens || !isStyleGuide(tokens)) {
    // Without a design there is no palette to be off: nothing to judge, nothing left to fix.
    return { applicable: 0, findings: [], checked: [entityKey] };
  }
  const captures = rendered(input).flatMap((capture) =>
    capture.appearance ? [{ ...capture, appearance: capture.appearance }] : [],
  );
  if (captures.length === 0) {
    return NOT_COMPARED;
  }
  const off = find(
    captures.map(({ appearance }) => appearance),
    tokens,
  ).filter(({ total }) => total >= minUses);
  if (off.length === 0) {
    return { applicable: 1, findings: [], checked: [entityKey] };
  }
  const listed = off.slice(0, MAX_LISTED);
  const usesAt = (screen: number) => listed.flatMap(({ uses }) => uses.get(screen) ?? []);
  const worst = captures
    .map((capture, screen) => ({ capture, uses: usesAt(screen) }))
    .reduce((most, each) => (each.uses.length > most.uses.length ? each : most));
  const pagesOf = ({ uses }: OffToken<Value>) =>
    new Set([...uses.keys()].map((screen) => captures[screen]?.pageUrl)).size;
  return {
    applicable: 1,
    checked: [entityKey],
    findings: [
      {
        entityKey,
        title: texts.title,
        detail: `${plural(off.length, texts.noun)}: ${off
          .slice(0, NAMED)
          .map(({ value }) => texts.name(value))
          .join(', ')}${off.length > NAMED ? ' …' : ''}`,
        evidence: [
          {
            kind: 'table',
            label: 'Used on the store, not in the design',
            columns: [texts.column, 'Nearest in the design', 'Used by', 'For example'],
            rows: listed.map((each) => [
              texts.name(each.value),
              texts.name(each.nearest),
              `${plural(each.total, 'element')} on ${plural(pagesOf(each), 'page')}`,
              [...each.uses.values()][0]?.[0]?.label ?? '',
            ]),
            ...(off.length > MAX_LISTED ? { total: off.length } : {}),
          },
          ...screenshotEvidence(worst.capture, worst.uses),
        ],
      },
    ],
  };
}

export const designOffPalette = defineRule<UiAuditInput, { distance: number; minUses: number }>({
  ...ui,
  id: 'ui.design.off_palette',
  scope: 'SITE',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  confidence: 0.7,
  title: 'Colors that aren’t in the design',
  description:
    'Texts and boxes on the store use colors that no frame of the design file has, beyond what the eye overlooks. They often come from apps or from settings changed by hand.',
  recommendation: 'Use the nearest color of the design, or add the color to it.',
  options: z.object({
    distance: z.number().min(0).max(50).default(5),
    minUses: z.number().int().min(1).max(100).default(3),
  }),
  evaluate: (input, { distance, minUses }) =>
    offTokenOutcome(
      input,
      'design-palette',
      minUses,
      {
        title: 'Colors that aren’t in the design',
        noun: 'color',
        column: 'Color',
        name: (color: string) => color,
      },
      (screens, tokens) => offPalette(screens, tokens, distance),
    ),
});

export const designOffScale = defineRule<UiAuditInput, { sizePx: number; minUses: number }>({
  ...ui,
  id: 'ui.design.off_scale',
  scope: 'SITE',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  confidence: 0.7,
  title: 'Font sizes that aren’t in the design',
  description:
    'Texts on the store have sizes that no text of the design file has. A store that keeps to few sizes looks calmer and is easier to maintain.',
  recommendation: 'Use the nearest size of the design’s type scale, or add the size to it.',
  options: z.object({
    sizePx: z.number().min(0).max(10).default(1),
    minUses: z.number().int().min(1).max(100).default(3),
  }),
  evaluate: (input, { sizePx, minUses }) =>
    offTokenOutcome(
      input,
      'design-type-scale',
      minUses,
      {
        title: 'Font sizes that aren’t in the design',
        noun: 'size',
        column: 'Font size',
        name: (size: number) => `${size} px`,
      },
      (screens, tokens) => offScale(screens, tokens, sizePx),
    ),
});
