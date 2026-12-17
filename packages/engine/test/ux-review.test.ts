import type { LayoutFacts, PageType } from '@qa/core';
import { describe, expect, it } from 'vitest';
import {
  runRules,
  screensToReview,
  UI_AI_RULES,
  UI_RULES,
  type UiAuditInput,
  type UiCapture,
  type UxRemark,
  uiFacts,
  uxReviewRequest,
  verifiedUxRemarks,
} from '../src/index.js';
import { ORIGIN } from './builders.js';

const MOBILE = { name: 'mobile', width: 390, height: 844 };
const TABLET = { name: 'tablet', width: 768, height: 1024 };
const DESKTOP = { name: 'desktop', width: 1440, height: 900 };

function screen(
  pageType: PageType,
  viewport = MOBILE,
  path = `/${pageType.toLowerCase()}`,
  overrides: Partial<UiCapture> = {},
): UiCapture {
  const layout: LayoutFacts = {
    viewport: { width: viewport.width, height: viewport.height, dpr: 1 },
    scrollWidth: viewport.width,
    scrollHeight: 2000,
    overflowing: [],
    obscuredControls: [],
    masks: [],
    captureVersion: 1,
    clippedText: [],
    smallTargets: [],
    smallText: [],
    images: [],
  };
  return {
    id: `${path}@${viewport.name}`,
    testRunId: 'run-1',
    pageUrl: new URL(path, ORIGIN).href,
    pageType,
    viewport,
    layout,
    error: null,
    screenshot: { width: viewport.width, height: 2000 },
    visual: null,
    ...overrides,
  };
}

const remark = (overrides: Partial<UxRemark> = {}): UxRemark => ({
  topic: 'CALL_TO_ACTION',
  where: 'Add to cart button',
  problem: 'The button is grey and looks disabled.',
  suggestion: 'Use the brand colour for it.',
  impact: 'LOW',
  confidence: 0.8,
  ...overrides,
});

const ids = (captures: UiCapture[]) => captures.map((capture) => capture.id);

describe('AI UX review of first screens (P12-03)', () => {
  it('reads one page per template, smallest and largest screens first, by what sells', () => {
    const captures = [
      screen('ARTICLE'),
      screen('PRODUCT', TABLET, '/a'),
      screen('PRODUCT', DESKTOP, '/a'),
      screen('PRODUCT', MOBILE, '/a'),
      screen('PRODUCT', MOBILE, '/b'),
      screen('HOME', DESKTOP, '/'),
      screen('HOME', MOBILE, '/'),
      screen('CART', MOBILE, '/cart', { layout: null, screenshot: null }),
      screen('PASSWORD'),
    ];
    expect(ids(screensToReview(captures, 10))).toEqual([
      '/@mobile',
      '/@desktop',
      '/a@mobile',
      '/a@desktop',
      '/article@mobile',
      '/a@tablet',
    ]);
    expect(ids(screensToReview(captures, 2))).toEqual(['/@mobile', '/@desktop']);
    expect(screensToReview(captures, 0)).toEqual([]);
    expect(screensToReview([], 5)).toEqual([]);
  });

  it('names the page and the screen, and asks for a fixed answer', () => {
    const request = uxReviewRequest(screen('PRODUCT'));
    expect(request.input).toBe("The first screen of the store's product page on mobile (390×844).");
    expect(request).toMatchObject({ schemaName: 'ux_review', temperature: 0 });
    expect(uxReviewRequest(screen('OTHER')).input).toContain("the store's page on mobile");
  });

  it('keeps remarks that say where and what, once per topic and place', () => {
    const kept = verifiedUxRemarks({
      remarks: [
        remark({ where: ' Add to cart button ' }),
        remark({ where: 'add to cart BUTTON', problem: 'Said twice.' }),
        remark({ topic: 'LAYOUT' }),
        remark({ where: '  ' }),
        remark({ where: 'Header', suggestion: '' }),
      ],
    });
    expect(kept).toEqual([remark(), remark({ topic: 'LAYOUT' })]);
  });

  const product = screen('PRODUCT');
  const home = screen('HOME', MOBILE, '/');
  const input = (remarks: UxRemark[], unreviewed: { reason: string; count: number }[] = []) =>
    ({
      captures: [product, home],
      now: '2026-12-15T10:00:00Z',
      uxReviews: {
        reviews: [{ captureId: product.id, remarks, model: 'qwen3.7-flash', cached: false }],
        unreviewed,
      },
    }) satisfies UiAuditInput;

  it('turns remarks into recommendations with the screen as evidence', () => {
    const data = input([
      remark(),
      remark({ where: 'Buy it now', impact: 'MEDIUM', confidence: 0.9 }),
      remark({ topic: 'LAYOUT', confidence: 0.3 }),
    ]);
    const result = runRules(UI_AI_RULES, data);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      rule: { id: 'ui.ai.call_to_action', findingType: 'RECOMMENDATION' },
      severity: 'MEDIUM',
      finding: {
        entityKey: `${product.pageUrl} @mobile`,
        detail: 'The button is grey and looks disabled.',
        confidence: 0.9,
      },
    });
    expect(result.findings[0]?.finding.evidence.map((item) => item.kind)).toEqual([
      'screenshot',
      'table',
      'text',
    ]);
    // Only the screen that was read counts as checked; the home page's issues stay as they are.
    const layout = result.executions.find((execution) => execution.rule.id === 'ui.ai.layout');
    expect([...(layout?.checked ?? [])]).toEqual([`${product.pageUrl} @mobile`]);
    // A project can listen to less certain remarks.
    const tuned = runRules(UI_AI_RULES, data, {
      'ui.ai.layout': { options: { minConfidence: 0.2 } },
    });
    expect(tuned.findings.map((entry) => entry.rule.id)).toContain('ui.ai.layout');
    expect(uiFacts(data, 10).aiUxReview).toEqual({ screens: 1, withRemarks: 1, unreviewed: [] });
  });

  it('never defects or scores, and vouches for nothing it did not read', () => {
    expect(UI_AI_RULES.every((rule) => rule.weight === 0 && rule.findingType !== 'DEFECT')).toBe(
      true,
    );
    const ids = new Set(UI_RULES.map((rule) => rule.id));
    expect(UI_AI_RULES.some((rule) => ids.has(rule.id))).toBe(false);
    const { uxReviews: _, ...unread } = input([]);
    for (const execution of runRules(UI_AI_RULES, unread).executions) {
      expect(execution).toMatchObject({ status: 'NOT_APPLICABLE', partial: true });
      expect(execution.checked.size).toBe(0);
    }
    const short = runRules(UI_AI_RULES, input([], [{ reason: 'BUDGET', count: 1 }]));
    expect(short.executions.every((execution) => execution.partial)).toBe(true);
  });
});
