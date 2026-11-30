import type { Finding, Rule, RuleMeta } from '../types.js';
import { defineRule } from '../types.js';
import type { UxAuditInput, UxResult } from './types.js';

const ux = { module: 'UX', category: 'UX', scope: 'SITE' } as const;

const evidenceOf = (result: UxResult) => ({
  kind: 'ux_test' as const,
  label: `${result.name} · ${result.viewport}`,
  testRunId: result.testRunId,
  resultId: result.id,
  status: result.status,
  preconditions: result.preconditions,
  pageUrl: result.pageUrl,
  target: result.target,
  action: result.action,
  expected: result.expected,
  actual: result.actual,
  failureReason: result.failureReason,
  durationMs: result.durationMs,
  hasScreenshot: result.hasScreenshot,
  details: result.details,
});

/**
 * One rule per UX test: a FAILED outcome is an issue, an ERRORED run is reported for
 * information (the test couldn't judge), a SKIPPED test is not applicable.
 */
function uxTestRule(
  spec: Omit<RuleMeta, 'module' | 'category' | 'scope'> & { testId: string },
): Rule<UxAuditInput> {
  const { testId, ...meta } = spec;
  return defineRule<UxAuditInput>({
    ...ux,
    ...meta,
    evaluate(input) {
      const results = input.results.filter(
        (result) => result.testId === testId && result.status !== 'SKIPPED',
      );
      const key = (result: UxResult) => `ux:${testId}@${result.viewport}`;
      const findings: Finding[] = results
        .filter((result) => result.status === 'FAILED' || result.status === 'ERRORED')
        .map((result) => ({
          entityKey: key(result),
          pageUrl: result.pageUrl,
          title:
            result.status === 'ERRORED' ? `Test could not finish — ${result.name}` : meta.title,
          detail: result.status === 'ERRORED' ? (result.failureReason ?? 'Error') : result.actual,
          ...(result.status === 'ERRORED'
            ? { severity: 'INFO' as const, findingType: 'INFO' as const }
            : {}),
          evidence: [evidenceOf(result)],
        }));
      return { applicable: results.length, findings, checked: results.map(key) };
    },
  });
}

export const consoleErrors = uxTestRule({
  testId: 'page.console_errors',
  id: 'ux.page.console_errors',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Scripts throw errors on key pages',
  description:
    'Uncaught exceptions and console errors often mean a broken widget, tracking or app script — sometimes a broken feature shoppers rely on.',
  recommendation: 'Fix or remove the failing scripts listed in the evidence.',
});

export const failedRequests = uxTestRule({
  testId: 'page.failed_requests',
  id: 'ux.page.failed_requests',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Page resources fail to load',
  description:
    'Images, scripts or styles that fail to load leave holes in the page or break features.',
  recommendation: 'Fix the failing resource URLs (or remove the references).',
});

export const linksResolve = uxTestRule({
  testId: 'nav.links_resolve',
  id: 'ux.nav.links_resolve',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Header or footer links lead to errors',
  description: 'Navigation links that end on an error page strand shoppers and waste crawl budget.',
  recommendation: 'Point the links at live pages or remove them.',
});

export const mobileMenu = uxTestRule({
  testId: 'nav.mobile_menu',
  id: 'ux.nav.mobile_menu',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Mobile menu doesn’t open',
  description:
    'On phones the menu button is the only way to the navigation; if it doesn’t open, shoppers are stuck.',
  recommendation: 'Fix the menu button (script errors and overlapping elements are common causes).',
});

export const searchResults = uxTestRule({
  testId: 'search.results',
  id: 'ux.search.results',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Search finds nothing for a real product',
  description:
    'A word from an existing product title returns no products, so shoppers who search give up.',
  recommendation:
    'Check the search app/settings and that products are published to the Online Store.',
});

export const addToCart = uxTestRule({
  testId: 'cart.add_to_cart',
  id: 'ux.cart.add_to_cart',
  severity: 'CRITICAL',
  findingType: 'DEFECT',
  title: 'Add to cart doesn’t add the item',
  description:
    'Clicking “Add to cart” did not change the cart (verified with the cart API, not just the click). Nobody can buy.',
  recommendation:
    'Fix the product form or cart script immediately; test with the variant in the evidence.',
});

export const cartLine = uxTestRule({
  testId: 'cart.page_line',
  id: 'ux.cart.page_line',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Cart page doesn’t show the cart’s items',
  description:
    'The cart holds an item but the cart page doesn’t list it, so shoppers can’t review or check out.',
  recommendation: 'Fix the cart template.',
});

export const checkoutReachable = uxTestRule({
  testId: 'checkout.reachable',
  id: 'ux.checkout.reachable',
  severity: 'CRITICAL',
  findingType: 'DEFECT',
  title: 'Checkout button doesn’t reach checkout',
  description:
    'With an item in the cart, the checkout button didn’t head to the checkout. (The test stops at the checkout redirect — no order is ever placed.)',
  recommendation: 'Fix the checkout button or the cart form.',
});

export const emptyCart = uxTestRule({
  testId: 'cart.empty_state',
  id: 'ux.cart.empty_state',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Empty cart gives no explanation',
  description: 'Visitors with an empty cart should see a message and a way back to shopping.',
  recommendation: 'Add an empty-cart message with a “Continue shopping” link.',
});
