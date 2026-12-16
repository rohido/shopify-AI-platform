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
  hasVideo: result.hasVideo ?? false,
  details: result.details,
});

/**
 * One rule per UX test: a FAILED outcome is an issue, a PASSED one verifies it. A test that
 * couldn't be judged (ERRORED) says nothing about the store: it neither touches an open issue nor
 * counts as a passed check; `auditBlocked` and `auditUnfinished` report it. SKIPPED tests are not
 * applicable; where the site has nothing of the kind, earlier issues with it are over.
 */
function uxTestRule(
  spec: Omit<RuleMeta, 'module' | 'category' | 'scope'> & { testId: string },
): Rule<UxAuditInput> {
  const { testId, ...meta } = spec;
  return defineRule<UxAuditInput>({
    ...ux,
    ...meta,
    evaluate(input) {
      const results = input.results.filter((result) => result.testId === testId);
      const judged = results.filter(({ status }) => status === 'PASSED' || status === 'FAILED');
      const absent = results.filter((result) => result.absent);
      const key = (result: UxResult) => `ux:${testId}@${result.viewport}`;
      return {
        applicable: judged.length,
        checked: [...judged, ...absent].map(key),
        findings: judged
          .filter((result) => result.status === 'FAILED')
          .map((result) => ({
            entityKey: key(result),
            pageUrl: result.pageUrl,
            detail: result.actual,
            evidence: [evidenceOf(result)],
          })),
      };
    },
  });
}

// ---------- tests that couldn't be judged (P9-08) ----------

/** One informational finding for all the tests a cause kept from being judged. */
function unjudgedRule(
  meta: Omit<RuleMeta, 'module' | 'category' | 'scope' | 'severity' | 'findingType'>,
  key: string,
  applies: (result: UxResult) => boolean,
): Rule<UxAuditInput> {
  return defineRule<UxAuditInput>({
    ...ux,
    ...meta,
    severity: 'INFO',
    findingType: 'INFO',
    evaluate(input) {
      const unjudged = input.results.filter(
        (result) => result.status === 'ERRORED' && applies(result),
      );
      const first = unjudged[0];
      return {
        applicable: input.results.length,
        checked: [key],
        findings: first
          ? [
              {
                entityKey: key,
                pageUrl: first.pageUrl,
                detail: `${unjudged.length} of ${input.results.length} tests couldn’t be judged`,
                evidence: [
                  {
                    kind: 'table',
                    label: 'Tests without a verdict',
                    columns: ['Test', 'Viewport', 'Reason'],
                    rows: unjudged.map((result) => [
                      result.name,
                      result.viewport,
                      result.failureReason ?? result.actual,
                    ]),
                    total: unjudged.length,
                  },
                ],
              },
            ]
          : [],
      };
    },
  });
}

export const auditBlocked = unjudgedRule(
  {
    id: 'ux.audit.blocked',
    title: 'The store’s bot protection stopped part of the audit',
    description:
      'The store answered the audit’s browser with a bot check or a rate limit. The audit stopped asking, waited and tried again, but some shopping journeys stayed without a verdict. Issues found earlier on those journeys stay open; nothing about them is known from this audit.',
    recommendation:
      'Authorize the audit: in the Shopify admin open Online Store → Preferences → Crawler access, create a signature for this domain and add it in the project settings. Without it the next audit tries again.',
  },
  'ux:audit:blocked',
  (result) => result.blocked === true,
);

export const auditUnfinished = unjudgedRule(
  {
    id: 'ux.audit.unfinished',
    title: 'Some shopping journeys could not finish',
    description:
      'An unexpected error or a timeout stopped these journeys before they could be judged. Issues found earlier on them stay open.',
    recommendation:
      'Run the audit again; if it keeps happening, check that the page loads reliably.',
  },
  'ux:audit:unfinished',
  (result) => result.blocked !== true,
);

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

// ---------- navigation (P9-04) ----------

export const mobileReach = uxTestRule({
  testId: 'nav.mobile_reach',
  id: 'ux.nav.mobile_reach',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Menu items can’t be reached on phones',
  description:
    'Opening the mobile menu and every submenu in it never showed some menu items (from the main menu in the store admin, or the desktop menu). Phone shoppers can’t browse to those pages.',
  recommendation:
    'Show every menu level in the mobile menu (accordions or drill-down panels), and check the theme uses the same menu on both widths.',
});

export const megaMenu = uxTestRule({
  testId: 'nav.mega_menu',
  id: 'ux.nav.mega_menu',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Header submenus don’t open',
  description:
    'Hovering or clicking a submenu in the desktop header didn’t show its links, so the pages under it can’t be reached from the menu.',
  recommendation: 'Fix the header’s dropdown or mega-menu script and styles.',
});

export const stickyHeader = uxTestRule({
  testId: 'nav.sticky_header',
  id: 'ux.nav.sticky_header',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Sticky header covers where in-page links jump to',
  description:
    'The header stays on screen, but in-page links (skip links, “jump to” links) land behind it: the start of the target is hidden, keyboard users lose their place (WCAG 2.4.11).',
  recommendation:
    'Leave room for the header: `scroll-padding-top` on the page (or `scroll-margin-top` on targets) equal to the header’s height.',
});

export const breadcrumbs = uxTestRule({
  testId: 'nav.breadcrumbs',
  id: 'ux.nav.breadcrumbs',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Breadcrumbs lead to wrong or broken pages',
  description:
    'A breadcrumb leads to an error or to a page that isn’t the one it names, or the last crumb isn’t the current page.',
  recommendation: 'Fix the breadcrumb links in the theme (collection and parent page URLs).',
});

// ---------- accessibility (P9-06) ----------

const A11Y_TEST = 'a11y.violations';

/** `wcag412` → `4.1.2`, `wcag1411` → `1.4.11`. */
const criterion = (tag: string) => {
  const digits = tag.slice(4);
  return `${digits[0]}.${digits[1]}.${digits.slice(2)}`;
};

/** One finding per axe-core rule broken with this impact, its elements as evidence. */
function accessibilityRule(
  impact: 'critical' | 'serious',
  meta: Omit<RuleMeta, 'module' | 'category' | 'scope'>,
): Rule<UxAuditInput> {
  return defineRule<UxAuditInput>({
    ...ux,
    ...meta,
    evaluate(input) {
      const result = input.results.find(
        (candidate) =>
          candidate.testId === A11Y_TEST &&
          (candidate.status === 'PASSED' || candidate.status === 'FAILED'),
      );
      const report = result?.accessibility;
      if (!result || !report) {
        return { applicable: 0, findings: [] };
      }
      const findings: Finding[] = report.violations
        .filter((violation) => violation.impact === impact)
        .map((violation) => ({
          entityKey: `ux:a11y:${violation.id}`,
          pageUrl: violation.url,
          title: violation.help,
          detail: `${violation.count} element${violation.count === 1 ? '' : 's'} on ${violation.pages.join(', ')}`,
          evidence: [
            {
              kind: 'table',
              label: 'Elements',
              columns: ['Page', 'Element', 'Problem', 'HTML'],
              rows: violation.nodes.map((node) => [
                node.page,
                node.target,
                node.summary,
                node.html,
              ]),
              total: violation.count,
            },
            {
              kind: 'list',
              label: 'WCAG success criteria',
              items: violation.wcag.map(criterion),
            },
            { kind: 'url', label: `axe-core rule ${violation.id}`, url: violation.helpUrl },
            evidenceOf(result),
          ],
        }));
      return {
        applicable: report.rulesRun.length,
        findings,
        checked: report.rulesRun.map((id) => `ux:a11y:${id}`),
      };
    },
  });
}

export const accessibilityCritical = accessibilityRule('critical', {
  id: 'ux.a11y.critical',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Critical accessibility barrier',
  description:
    'axe-core found a WCAG 2 A/AA failure with critical impact: people using a screen reader or a keyboard can’t use part of the page, such as a button without a name, a form field without a label or an image without alt text.',
  recommendation:
    'Fix the listed elements as the linked axe-core rule explains; most come from theme snippets (icon buttons, form fields, images).',
});

export const accessibilitySerious = accessibilityRule('serious', {
  id: 'ux.a11y.serious',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Serious accessibility barrier',
  description:
    'axe-core found a WCAG 2 A/AA failure with serious impact, such as text too faint to read, a link without a name or ARIA that contradicts the element: some people can’t read or operate that part of the page.',
  recommendation:
    'Fix the listed elements as the linked axe-core rule explains (colours in the theme settings, labels in theme snippets).',
});

// ---------- forms (P9-05) ----------

export const newsletterRequired = uxTestRule({
  testId: 'form.newsletter_required',
  id: 'ux.form.newsletter_required',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Newsletter signup says nothing when the email is missing',
  description:
    'Submitting the newsletter signup with the email left empty showed no message, or claimed success. Shoppers who skip or lose the field believe they subscribed.',
  recommendation:
    'Make the email field required (`required`, `type="email"`) and show the form’s errors (`form.errors`) next to it.',
});

export const newsletterEmail = uxTestRule({
  testId: 'form.newsletter_email',
  id: 'ux.form.newsletter_email',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Newsletter signup takes an invalid email without a word',
  description:
    'Submitting the newsletter signup with an address that isn’t one (no “@”) showed no message, or claimed success. A shopper with a typo never hears from the store.',
  recommendation:
    'Use `type="email"` on the field and show the form’s errors (`form.errors`) next to it.',
});

export const contactRequired = uxTestRule({
  testId: 'form.contact_required',
  id: 'ux.form.contact_required',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Contact form says nothing when required fields are empty',
  description:
    'Submitting the contact form with its required fields empty showed no message, or claimed success. Shoppers think their message was sent when it wasn’t.',
  recommendation:
    'Mark the required fields (`required`) and show the form’s errors (`form.errors`) where the shopper sees them.',
});

export const contactEmail = uxTestRule({
  testId: 'form.contact_email',
  id: 'ux.form.contact_email',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Contact form takes an invalid email without a word',
  description:
    'Submitting the contact form with an address that isn’t one (no “@”) showed no message, or claimed success. The store can’t answer a message without a valid email.',
  recommendation:
    'Use `type="email"` on the field and show the form’s errors (`form.errors`) where the shopper sees them.',
});

// ---------- collections (P9-03) ----------

export const collectionFilter = uxTestRule({
  testId: 'collection.filter',
  id: 'ux.collection.filter',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Filters show products that don’t match',
  description:
    'After choosing a filter on a collection page, products that don’t meet it were still listed (checked against each product’s own data), or the filter changed nothing. Shoppers can’t narrow down the catalogue.',
  recommendation:
    'Check the filter setup in Search & Discovery and the theme’s filter form (the values it sends and the results it renders).',
});

export const collectionSort = uxTestRule({
  testId: 'collection.sort',
  id: 'ux.collection.sort',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Sorting by price puts products out of order',
  description:
    'With “Price, low to high” chosen, the collection lists products that cost more before cheaper ones (sold-out products listed last are allowed).',
  recommendation:
    'Fix the theme’s sort control or the prices its product cards show; check apps that reorder collections.',
});

export const collectionPagination = uxTestRule({
  testId: 'collection.pagination',
  id: 'ux.collection.pagination',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Shoppers can’t reach the rest of the collection',
  description:
    'The collection holds more products than its first page shows, but the next page, “Load more” or infinite scroll brings no new products, or repeats the first page.',
  recommendation: 'Fix the collection’s pagination or infinite scroll in the theme.',
});

// ---------- the cart page (P9-02) ----------

export const cartPersistence = uxTestRule({
  testId: 'cart.persistence',
  id: 'ux.cart.persistence',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Cart is lost when shoppers come back to it',
  description:
    'The cart held an item, but opening the cart page again showed it empty (checked with the cart API). Shoppers who look around before buying lose their cart.',
  recommendation:
    'Look for scripts or apps that clear or replace the cart, and check the cart cookie on the store’s domains.',
});

export const cartQuantity = uxTestRule({
  testId: 'cart.quantity',
  id: 'ux.cart.quantity',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Changing the quantity doesn’t update the cart',
  description:
    'Raising or lowering the quantity on the cart page didn’t change the cart, or the page shows another quantity than the cart holds.',
  recommendation: 'Fix the cart’s quantity buttons or field (the theme’s cart script).',
});

export const cartSubtotal = uxTestRule({
  testId: 'cart.subtotal',
  id: 'ux.cart.subtotal',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Cart page shows the wrong total',
  description:
    'The total on the cart page doesn’t match the cart (compared in the visitor’s currency), usually because it isn’t updated after a change. Shoppers meet another amount at checkout.',
  recommendation:
    'Make the cart page re-render its totals from the cart after every change; check apps that rewrite prices.',
});

export const cartFreeShipping = uxTestRule({
  testId: 'cart.free_shipping',
  id: 'ux.cart.free_shipping',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Free-shipping progress doesn’t add up',
  description:
    'The “spend X more for free shipping” message doesn’t follow the cart total: what’s left plus the total doesn’t stay at the threshold, or it promises free shipping too early.',
  recommendation:
    'Compute the progress from the cart total after every change (and in the visitor’s currency).',
});

export const cartDiscountInvalid = uxTestRule({
  testId: 'cart.discount_invalid',
  id: 'ux.cart.discount_invalid',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Invalid discount codes get no message',
  description:
    'A made-up code entered in the cart’s discount field got no message, so shoppers can’t tell whether their code worked.',
  recommendation: 'Show a clear message when a code can’t be applied.',
});

export const cartRemove = uxTestRule({
  testId: 'cart.remove',
  id: 'ux.cart.remove',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Removing an item from the cart doesn’t work',
  description:
    'Clicking remove left the item in the cart, or the page still listed it after it was gone.',
  recommendation: 'Fix the cart line’s remove control (the theme’s cart script).',
});

export const cartDrawer = uxTestRule({
  testId: 'cart.drawer',
  id: 'ux.cart.drawer',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Cart drawer doesn’t open or show the cart',
  description:
    'The cart button in the header opened neither a drawer nor the cart page, or the drawer didn’t list what’s in the cart.',
  recommendation: 'Fix the header’s cart button and the cart drawer’s contents.',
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

// ---------- variant matrix (P9-01) ----------

export const variantPrice = uxTestRule({
  testId: 'variant.price',
  id: 'ux.variant.price',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Picked variant shows another price',
  description:
    'After picking a variant, the product page still shows a different price than that variant costs (compared with what the platform serves for the variant in the same currency), so shoppers find a surprise in the cart.',
  recommendation:
    'Fix the theme’s variant script or price block so it updates when a variant is picked; check apps that rewrite prices.',
});

export const variantAvailability = uxTestRule({
  testId: 'variant.availability',
  id: 'ux.variant.availability',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Add to cart doesn’t follow the variant’s stock',
  description:
    'For the picked variant, add to cart is disabled although it is in stock (lost sales), or enabled although it is sold out (failed adds and disappointed shoppers).',
  recommendation:
    'Fix the theme’s variant script so the button follows the picked variant’s availability, and check inventory apps that hide or show it.',
});

export const variantUrl = uxTestRule({
  testId: 'variant.url',
  id: 'ux.variant.url',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Variant links don’t work',
  description:
    'Picking a variant doesn’t update the page link (`?variant=`), or a link to a variant opens another one. Shared links, ads and shopping feeds then land on the wrong variant.',
  recommendation:
    'Make the theme write the picked variant into the URL and preselect the variant a `?variant=` link names.',
});

export const variantImage = uxTestRule({
  testId: 'variant.image',
  id: 'ux.variant.image',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Variant photo doesn’t show',
  description:
    'The picked variant has its own photo, but the product page keeps showing another one, so shoppers can’t see the colour or style they chose.',
  recommendation:
    'Attach the photo to the variant in the admin and make the theme switch the main photo when a variant is picked.',
});
