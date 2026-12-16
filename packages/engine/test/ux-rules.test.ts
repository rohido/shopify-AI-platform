import { describe, expect, it } from 'vitest';
import { runRules, UX_RULES, type UxResult, uxFacts } from '../src/index.js';

let seq = 0;
function result(
  testId: string,
  status: UxResult['status'],
  overrides: Partial<UxResult> = {},
): UxResult {
  seq += 1;
  return {
    id: `res-${seq}`,
    testRunId: 'run-1',
    testId,
    name: testId,
    viewport: 'desktop',
    status,
    preconditions: 'Product page, empty cart',
    pageUrl: 'https://demo-store.com/products/tee',
    target: 'button[name="add"]',
    action: 'Click “Add to cart”',
    expected: '/cart.js item count rises by 1',
    actual: status === 'PASSED' ? 'item count 0 → 1' : 'item count 0 → 0',
    failureReason: status === 'FAILED' ? 'The button responded but the cart did not change' : null,
    durationMs: 1200,
    hasScreenshot: true,
    details: [],
    ...overrides,
  };
}

describe('UX rules', () => {
  it('turn failed outcomes into issues and leave what wasn’t judged alone', () => {
    const data = {
      now: '2026-11-30T10:00:00Z',
      results: [
        result('cart.add_to_cart', 'FAILED'),
        result('search.results', 'PASSED'),
        result('nav.mobile_menu', 'ERRORED', {
          failureReason: 'Timeout 20000ms exceeded',
          viewport: 'mobile',
        }),
        result('checkout.reachable', 'SKIPPED'),
      ],
    };
    const outcome = runRules(UX_RULES, data);
    const findings = outcome.findings.map((f) => ({
      rule: f.rule.id,
      key: f.finding.entityKey,
      severity: f.severity,
    }));
    expect(findings).toEqual([
      { rule: 'ux.audit.unfinished', key: 'ux:audit:unfinished', severity: 'INFO' },
      { rule: 'ux.cart.add_to_cart', key: 'ux:cart.add_to_cart@desktop', severity: 'CRITICAL' },
    ]);
    const add = outcome.findings.find((f) => f.rule.id === 'ux.cart.add_to_cart');
    expect(add?.finding.evidence[0]).toMatchObject({
      kind: 'ux_test',
      expected: '/cart.js item count rises by 1',
      actual: 'item count 0 → 0',
      failureReason: 'The button responded but the cart did not change',
    });
    const status = (id: string) => outcome.executions.find((e) => e.rule.id === id)?.status;
    expect(status('ux.checkout.reachable')).toBe('NOT_APPLICABLE');
    expect(status('ux.search.results')).toBe('EXECUTED');
    expect(uxFacts(data, 9000)).toEqual({
      kind: 'UX',
      tests: 4,
      passed: 1,
      failed: 1,
      skipped: 1,
      errored: 1,
      durationMs: 9000,
    });
  });

  it('report unreachable menu items, closed submenus, covering headers and bad crumbs (P9-04)', () => {
    const outcome = runRules(UX_RULES, {
      now: '2026-12-09T10:00:00Z',
      results: [
        result('nav.mobile_reach', 'FAILED', {
          actual: '1 of 4 menu items unreachable',
          viewport: 'mobile',
        }),
        result('nav.mega_menu', 'PASSED'),
        result('nav.sticky_header', 'FAILED', {
          actual: '1 of 2 jump targets start under the header',
        }),
        result('nav.breadcrumbs', 'SKIPPED'),
      ],
    });
    expect(
      outcome.findings.map((f) => [f.rule.id, f.severity, f.finding.entityKey]).sort(),
    ).toEqual([
      ['ux.nav.mobile_reach', 'HIGH', 'ux:nav.mobile_reach@mobile'],
      ['ux.nav.sticky_header', 'LOW', 'ux:nav.sticky_header@desktop'],
    ]);
    const status = (id: string) => outcome.executions.find((e) => e.rule.id === id)?.status;
    expect(status('ux.nav.mega_menu')).toBe('EXECUTED');
    expect(status('ux.nav.breadcrumbs')).toBe('NOT_APPLICABLE');
  });

  it('let go of issues with what a site doesn’t have', () => {
    const { executions, findings } = runRules(UX_RULES, {
      now: '2026-12-16T10:00:00Z',
      results: [
        result('search.results', 'SKIPPED', { absent: true }),
        result('cart.drawer', 'SKIPPED'),
      ],
    });
    expect(findings).toEqual([]);
    const checked = (id: string) => [
      ...(executions.find((execution) => execution.rule.id === id)?.checked ?? []),
    ];
    expect(checked('ux.search.results')).toEqual(['ux:search.results@desktop']);
    expect(checked('ux.cart.drawer')).toEqual([]);
  });

  it('never judge a store by what its bot protection stopped (P9-08)', () => {
    const reason = 'The store’s bot protection challenged the audit’s browser (HTTP 429)';
    const outcome = runRules(UX_RULES, {
      now: '2026-12-11T10:00:00Z',
      results: [
        result('search.results', 'PASSED'),
        result('cart.add_to_cart', 'ERRORED', { blocked: true, failureReason: reason }),
        result('cart.quantity', 'ERRORED', { blocked: true, failureReason: reason }),
      ],
    });
    // One finding says so; the tests' own rules neither flag, verify nor count as passed.
    expect(outcome.findings.map((f) => [f.rule.id, f.severity, f.finding.detail])).toEqual([
      ['ux.audit.blocked', 'INFO', '2 of 3 tests couldn’t be judged'],
    ]);
    expect(outcome.findings[0]?.finding.evidence[0]).toMatchObject({
      kind: 'table',
      total: 2,
      rows: [
        ['cart.add_to_cart', 'desktop', reason],
        ['cart.quantity', 'desktop', reason],
      ],
    });
    const execution = (id: string) => outcome.executions.find((e) => e.rule.id === id);
    expect(execution('ux.cart.add_to_cart')).toMatchObject({
      status: 'NOT_APPLICABLE',
      applicable: 0,
    });
    expect(execution('ux.cart.add_to_cart')?.checked.size).toBe(0);
    expect(execution('ux.search.results')?.status).toBe('EXECUTED');
    // The next audit that judges everything verifies the finding.
    const clean = runRules(UX_RULES, {
      now: '2026-12-12T10:00:00Z',
      results: [result('search.results', 'PASSED')],
    });
    expect([
      ...(clean.executions.find((e) => e.rule.id === 'ux.audit.blocked')?.checked ?? []),
    ]).toEqual(['ux:audit:blocked']);
  });

  it('report each broken accessibility rule once, by impact, and verify the fixed ones (P9-06)', () => {
    const violation = (id: string, impact: 'critical' | 'serious', count: number) => ({
      id,
      impact,
      help: `${id} help`,
      helpUrl: `https://dequeuniversity.com/rules/axe/4.14/${id}`,
      wcag: ['wcag412', 'wcag1411'],
      count,
      url: 'https://demo-store.com/',
      pages: ['/', '/ (mobile)'],
      nodes: [
        {
          page: '/ (mobile)',
          target: '.menu-toggle',
          html: '<button class="menu-toggle">',
          summary: 'Element does not have inner text that is visible to screen readers',
        },
      ],
    });
    const scanned = (status: UxResult['status']) =>
      result('a11y.violations', status, {
        accessibility: {
          pages: [{ url: 'https://demo-store.com/', viewport: 'desktop' }],
          rulesRun: ['button-name', 'color-contrast', 'image-alt'],
          violations: [
            violation('button-name', 'critical', 3),
            violation('color-contrast', 'serious', 1),
          ],
        },
      });
    const outcome = runRules(UX_RULES, {
      now: '2026-12-10T10:00:00Z',
      results: [scanned('FAILED')],
    });
    const a11y = outcome.findings.filter((f) => f.rule.id.startsWith('ux.a11y.'));
    expect(a11y.map((f) => [f.rule.id, f.severity, f.finding.entityKey, f.finding.detail])).toEqual(
      [
        ['ux.a11y.critical', 'HIGH', 'ux:a11y:button-name', '3 elements on /, / (mobile)'],
        ['ux.a11y.serious', 'MEDIUM', 'ux:a11y:color-contrast', '1 element on /, / (mobile)'],
      ],
    );
    expect(a11y[0]?.finding.title).toBe('button-name help');
    expect(a11y[0]?.finding.evidence).toContainEqual({
      kind: 'list',
      label: 'WCAG success criteria',
      items: ['4.1.2', '1.4.11'],
    });
    // Every rule that ran was checked: image-alt, broken before and not now, verifies as fixed.
    const critical = outcome.executions.find((e) => e.rule.id === 'ux.a11y.critical');
    expect([...(critical?.checked ?? [])].sort()).toEqual([
      'ux:a11y:button-name',
      'ux:a11y:color-contrast',
      'ux:a11y:image-alt',
    ]);
    // A scan that didn't run judges nothing.
    const blocked = runRules(UX_RULES, {
      now: '2026-12-10T10:00:00Z',
      results: [scanned('ERRORED')],
    });
    const status = (id: string) => blocked.executions.find((e) => e.rule.id === id)?.status;
    expect(status('ux.a11y.critical')).toBe('NOT_APPLICABLE');
    expect(status('ux.a11y.serious')).toBe('NOT_APPLICABLE');
  });

  it('report forms that say nothing or claim success, and only the forms checked (P9-05)', () => {
    const outcome = runRules(UX_RULES, {
      now: '2026-12-10T10:00:00Z',
      results: [
        result('form.newsletter_required', 'FAILED', { actual: 'The form reported success' }),
        result('form.newsletter_email', 'PASSED'),
        result('form.contact_required', 'FAILED', { actual: 'No message' }),
        result('form.contact_email', 'SKIPPED'),
      ],
    });
    expect(outcome.findings.map((f) => [f.rule.id, f.severity, f.finding.detail]).sort()).toEqual([
      ['ux.form.contact_required', 'MEDIUM', 'No message'],
      ['ux.form.newsletter_required', 'MEDIUM', 'The form reported success'],
    ]);
    const status = (id: string) => outcome.executions.find((e) => e.rule.id === id)?.status;
    expect(status('ux.form.newsletter_email')).toBe('EXECUTED');
    expect(status('ux.form.contact_email')).toBe('NOT_APPLICABLE');
  });

  it('report broken collection filters, sorting and pagination (P9-03)', () => {
    const outcome = runRules(UX_RULES, {
      now: '2026-12-08T10:00:00Z',
      results: [
        result('collection.filter', 'FAILED', { actual: '2 problems' }),
        result('collection.sort', 'PASSED'),
        result('collection.pagination', 'SKIPPED'),
      ],
    });
    expect(outcome.findings.map((f) => [f.rule.id, f.severity, f.finding.detail])).toEqual([
      ['ux.collection.filter', 'HIGH', '2 problems'],
    ]);
    const status = (id: string) => outcome.executions.find((e) => e.rule.id === id)?.status;
    expect(status('ux.collection.sort')).toBe('EXECUTED');
    expect(status('ux.collection.pagination')).toBe('NOT_APPLICABLE');
  });

  it('report each way the cart page goes wrong, and only what was checked (P9-02)', () => {
    const data = {
      now: '2026-12-07T10:00:00Z',
      results: [
        result('cart.quantity', 'FAILED', { actual: '1 step went wrong' }),
        result('cart.subtotal', 'FAILED', { actual: 'Wrong in 1 of 3 states' }),
        result('cart.persistence', 'PASSED'),
        result('cart.remove', 'PASSED'),
        result('cart.free_shipping', 'SKIPPED'),
        result('cart.discount_invalid', 'FAILED', { actual: 'No message' }),
        result('cart.drawer', 'SKIPPED'),
      ],
    };
    const outcome = runRules(UX_RULES, data);
    expect(outcome.findings.map((f) => [f.rule.id, f.severity, f.finding.detail]).sort()).toEqual([
      ['ux.cart.discount_invalid', 'LOW', 'No message'],
      ['ux.cart.quantity', 'HIGH', '1 step went wrong'],
      ['ux.cart.subtotal', 'HIGH', 'Wrong in 1 of 3 states'],
    ]);
    const status = (id: string) => outcome.executions.find((e) => e.rule.id === id)?.status;
    expect(status('ux.cart.remove')).toBe('EXECUTED');
    expect(status('ux.cart.free_shipping')).toBe('NOT_APPLICABLE');
    expect(status('ux.cart.drawer')).toBe('NOT_APPLICABLE');
  });

  it('report each way a product page fails to follow the picked variant (P9-01)', () => {
    const data = {
      now: '2026-12-07T10:00:00Z',
      results: [
        // The matrix carries the table; the rules judge one respect each.
        result('variant.matrix', 'FAILED'),
        result('variant.price', 'FAILED', {
          details: ['Sand / 42 (variant 83): shows “$89.00”, expected 94.00 USD'],
        }),
        result('variant.availability', 'PASSED'),
        result('variant.url', 'FAILED'),
        result('variant.image', 'SKIPPED'),
      ],
    };
    const outcome = runRules(UX_RULES, data);
    expect(
      outcome.findings.map((f) => [f.rule.id, f.finding.entityKey, f.severity]).sort(),
    ).toEqual([
      ['ux.variant.price', 'ux:variant.price@desktop', 'HIGH'],
      ['ux.variant.url', 'ux:variant.url@desktop', 'MEDIUM'],
    ]);
    const status = (id: string) => outcome.executions.find((e) => e.rule.id === id)?.status;
    expect(status('ux.variant.availability')).toBe('EXECUTED');
    expect(status('ux.variant.image')).toBe('NOT_APPLICABLE');
    expect(UX_RULES.some((rule) => rule.id === 'ux.variant.matrix')).toBe(false);
  });
});
