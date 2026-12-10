import type { AxeResults, RunOptions } from 'axe-core';
import axe from 'axe-core';
import type { Page } from 'playwright-core';

/**
 * Accessibility essentials (P9-06): axe-core's WCAG 2 A/AA rules on the pages a journey already
 * loaded, keeping only what blocks people (impact critical or serious).
 */

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
/** Checked by other modules already: tap targets (UI), the page title and its language (SEO). */
const COVERED_ELSEWHERE = ['target-size', 'document-title', 'html-has-lang'];
const IMPACTS = ['critical', 'serious'] as const;
export type A11yImpact = (typeof IMPACTS)[number];
/** Elements kept per rule on one page, and per rule in the whole report. */
const NODES_PER_PAGE = 5;
const NODES_PER_RULE = 10;
/** A scan that takes longer is given up (a page busy with scripts). */
const SCAN_MS = 30_000;

/** One rule a page breaks, with a few of the elements that break it. */
export interface A11yPageViolation {
  id: string;
  impact: A11yImpact;
  help: string;
  helpUrl: string;
  /** WCAG success criteria, as axe tags them (`wcag412`). */
  wcag: string[];
  /** Elements that break it on this page. */
  count: number;
  /** Each with axe's explanation of what is wrong with it (`summary`). */
  nodes: { target: string; html: string; summary: string }[];
}

/** One page scanned at one viewport. */
export interface A11yScan {
  url: string;
  viewport: string;
  /** Every rule that ran, broken or not (what a fixed issue is verified against). */
  rulesRun: string[];
  violations: A11yPageViolation[];
}

/** One rule broken somewhere: on which pages, by how many elements (a few shown). */
export interface A11yViolation {
  id: string;
  impact: A11yImpact;
  help: string;
  helpUrl: string;
  wcag: string[];
  count: number;
  /** The first page it's broken on (address); `pages` names them all. */
  url: string;
  pages: string[];
  nodes: { page: string; target: string; html: string; summary: string }[];
}

export interface AccessibilityReport {
  pages: { url: string; viewport: string }[];
  rulesRun: string[];
  violations: A11yViolation[];
}

/** axe as the page sees it once injected. */
interface PageAxe {
  run(context: Document, options: RunOptions): Promise<AxeResults>;
}

/** Scans the page as it is now; injects axe-core first when the page doesn't have it yet. */
export async function scanAccessibility(page: Page, viewport: string): Promise<A11yScan> {
  if (!(await page.evaluate(() => 'axe' in window))) {
    await page.evaluate(axe.source);
  }
  const scan = await page.evaluate(
    async ({ tags, disabled, impacts, perPage, timeoutMs }) => {
      const engine = (window as unknown as { axe: PageAxe }).axe;
      const results = await Promise.race([
        engine.run(document, {
          runOnly: { type: 'tag', values: tags },
          rules: Object.fromEntries(disabled.map((id) => [id, { enabled: false }])),
          resultTypes: ['violations'],
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('The accessibility scan took too long')), timeoutMs),
        ),
      ]);
      const selector = (target: readonly unknown[]) =>
        target.map((part) => (Array.isArray(part) ? part.join(' >>> ') : String(part))).join(' ');
      return {
        rulesRun: [
          ...results.passes,
          ...results.violations,
          ...results.incomplete,
          ...results.inapplicable,
        ].map((rule) => rule.id),
        violations: results.violations.flatMap((rule) => {
          const impact = impacts.find((candidate) => candidate === rule.impact);
          return impact
            ? [
                {
                  id: rule.id,
                  impact,
                  help: rule.help,
                  helpUrl: rule.helpUrl,
                  wcag: rule.tags.filter((tag) => /^wcag\d{3,4}$/.test(tag)),
                  count: rule.nodes.length,
                  nodes: rule.nodes.slice(0, perPage).map((node) => ({
                    target: selector(node.target),
                    html: node.html.replace(/\s+/g, ' ').slice(0, 200),
                    // axe lists one reason per line under “Fix any/all of the following:”.
                    summary: (node.failureSummary ?? '')
                      .split('\n')
                      .map((line) => line.trim())
                      .filter(
                        (line) => line !== '' && !/^Fix (?:any|all) of the following:$/.test(line),
                      )
                      .join('; ')
                      .slice(0, 240),
                  })),
                },
              ]
            : [];
        }),
      };
    },
    {
      tags: TAGS,
      disabled: COVERED_ELSEWHERE,
      impacts: [...IMPACTS],
      perPage: NODES_PER_PAGE,
      timeoutMs: SCAN_MS,
    },
  );
  return { url: page.url(), viewport, ...scan };
}

/** A page as reports name it: its path, and the viewport when it isn't the desktop one. */
const pageLabel = (scan: A11yScan, origin: string, desktop: string) => {
  const url = new URL(scan.url, origin);
  const path = `${url.pathname}${url.search}`;
  return scan.viewport === desktop ? path : `${path} (${scan.viewport})`;
};

/** The scans as one report: each broken rule once, critical first (pure). */
export function accessibilityReport(
  scans: readonly A11yScan[],
  origin: string,
  desktop: string,
): AccessibilityReport {
  const byRule = new Map<string, A11yViolation>();
  for (const scan of scans) {
    const page = pageLabel(scan, origin, desktop);
    for (const violation of scan.violations) {
      const known = byRule.get(violation.id);
      const nodes = violation.nodes.map((node) => ({ page, ...node }));
      if (known) {
        known.count += violation.count;
        known.pages.push(page);
        known.nodes.push(...nodes.slice(0, NODES_PER_RULE - known.nodes.length));
        if (violation.impact === 'critical') {
          known.impact = 'critical';
        }
      } else {
        byRule.set(violation.id, {
          ...violation,
          url: scan.url,
          pages: [page],
          nodes: nodes.slice(0, NODES_PER_RULE),
        });
      }
    }
  }
  return {
    pages: scans.map((scan) => ({ url: scan.url, viewport: scan.viewport })),
    rulesRun: [...new Set(scans.flatMap((scan) => scan.rulesRun))].sort(),
    violations: [...byRule.values()].sort(
      (a, b) =>
        IMPACTS.indexOf(a.impact) - IMPACTS.indexOf(b.impact) ||
        b.count - a.count ||
        a.id.localeCompare(b.id),
    ),
  };
}

/** One line per broken rule, for the result's details. */
export const violationLine = (violation: A11yViolation): string =>
  `${violation.impact} · ${violation.id}: ${violation.help} (${violation.count} element${violation.count === 1 ? '' : 's'}; ${violation.pages.join(', ')})`;
