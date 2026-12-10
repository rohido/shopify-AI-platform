import { describe, expect, it } from 'vitest';
import { type A11yScan, accessibilityReport, violationLine } from '../src/accessibility.js';

const ORIGIN = 'https://shop.test';
const violation = (
  id: string,
  impact: 'critical' | 'serious',
  count: number,
  target = `#${id}`,
) => ({
  id,
  impact,
  help: `${id} help`,
  helpUrl: `${ORIGIN}/help/${id}`,
  wcag: ['wcag412'],
  count,
  nodes: [{ target, html: `<b id="${id}">`, summary: `${id} problem` }],
});
const scan = (path: string, viewport: string, violations: A11yScan['violations']): A11yScan => ({
  url: `${ORIGIN}${path}`,
  viewport,
  rulesRun: ['button-name', 'color-contrast', 'image-alt', 'label'],
  violations,
});

describe('accessibility report (P9-06)', () => {
  it('lists each broken rule once, with its pages and elements, critical first', () => {
    const report = accessibilityReport(
      [
        scan('/', 'desktop', [violation('color-contrast', 'serious', 4)]),
        scan('/', 'mobile', [violation('button-name', 'critical', 1, '.menu-toggle')]),
        scan('/products/a', 'desktop', [
          violation('color-contrast', 'serious', 2),
          violation('label', 'critical', 3),
        ]),
      ],
      ORIGIN,
      'desktop',
    );
    expect(report.violations.map((v) => [v.id, v.impact, v.count, v.pages])).toEqual([
      ['label', 'critical', 3, ['/products/a']],
      ['button-name', 'critical', 1, ['/ (mobile)']],
      ['color-contrast', 'serious', 6, ['/', '/products/a']],
    ]);
    expect(report.violations[1]?.nodes).toEqual([
      {
        page: '/ (mobile)',
        target: '.menu-toggle',
        html: '<b id="button-name">',
        summary: 'button-name problem',
      },
    ]);
    expect(report.rulesRun).toEqual(['button-name', 'color-contrast', 'image-alt', 'label']);
    expect(report.pages).toHaveLength(3);
    const contrast = report.violations[2];
    expect(contrast && violationLine(contrast)).toBe(
      'serious · color-contrast: color-contrast help (6 elements; /, /products/a)',
    );
  });

  it('takes the worst impact a rule had on any page', () => {
    const report = accessibilityReport(
      [
        scan('/', 'desktop', [violation('aria-valid-attr-value', 'serious', 1)]),
        scan('/cart', 'desktop', [violation('aria-valid-attr-value', 'critical', 1)]),
      ],
      ORIGIN,
      'desktop',
    );
    expect(report.violations.map((v) => [v.id, v.impact, v.count])).toEqual([
      ['aria-valid-attr-value', 'critical', 2],
    ]);
  });

  it('is empty when nothing is broken', () => {
    expect(accessibilityReport([scan('/', 'desktop', [])], ORIGIN, 'desktop').violations).toEqual(
      [],
    );
  });
});
