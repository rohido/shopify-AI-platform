import type { Browser, Page } from 'playwright-core';
import {
  type A11yScan,
  accessibilityReport,
  scanAccessibility,
  violationLine,
} from './accessibility.js';
import { closedError, gotoUnblocked, StoreBlockedError } from './blocked.js';
import { CART_STEPS, cartJourneys } from './cart.js';
import { COLLECTION_STEPS, collectionJourneys } from './collection.js';
import { FORM_STEPS, formJourneys } from './forms.js';
import { linksResolve, mobileMenu, navigationJourneys } from './navigation.js';
import { emptyLog, type SessionLog } from './session.js';
import { dismissOverlays, stabilize } from './stabilize.js';
import { type Ctx, DETAILS, inSession, open, skipped } from './ux-session.js';
import type { UxPlan, UxRunOptions, UxTestId, UxTestResult } from './ux-types.js';
import {
  checkProductVariants,
  MAX_VARIANT_PRODUCTS,
  type VariantCheck,
  type VariantMatrix,
  type VariantRow,
} from './variants.js';

export { isForbiddenUx } from './ux-session.js';
export type { MenuItemPlan, UxPlan, UxRunOptions, UxTestId, UxTestResult } from './ux-types.js';

/** Visits the sampled templates once and judges console errors and failed requests from it. */
/** axe-core on the page as loaded; a page it can't scan is left out (P9-06). */
async function scanned(page: Page, viewport: string, into: A11yScan[]): Promise<void> {
  const scan = await scanAccessibility(page, viewport).catch(() => null);
  if (scan) {
    into.push(scan);
  }
}

/**
 * The home page at phone width, by resizing the loaded page (no new page load): menus and
 * buttons only phones see are scanned too.
 */
async function scannedAtPhoneWidth(ctx: Ctx, page: Page, into: A11yScan[]): Promise<void> {
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: ctx.plan.mobile.width, height: ctx.plan.mobile.height });
  await page.waitForTimeout(500);
  await scanned(page, ctx.plan.mobile.name, into);
  if (desktop) {
    await page.setViewportSize(desktop);
  }
}

async function pageHealth(ctx: Ctx): Promise<UxTestResult[]> {
  const pages = ctx.plan.pages.slice(0, 6);
  let log: SessionLog | null = null;
  const scans: A11yScan[] = [];
  const visit = await inSession(
    ctx,
    ctx.plan.desktop,
    'page.console_errors',
    'No console errors on key pages',
    async (session) => {
      // A second attempt (after a block) starts over.
      scans.length = 0;
      for (const entry of pages) {
        await open(ctx, session.page, entry.url).catch((error: unknown) => {
          // A page that didn't load is the failed-requests test's; a blocked one judges nothing.
          if (error instanceof StoreBlockedError) {
            throw error;
          }
        });
        await stabilize(session.page, { maxScrollPx: 4_000 });
        await scanned(session.page, ctx.plan.desktop.name, scans);
        if (entry === pages[0]) {
          await scannedAtPhoneWidth(ctx, session.page, scans);
        }
      }
      // Files a closed store didn't get asked for aren't failed requests of its pages.
      if (session.log.blockedRequests.some((entry) => entry.reason === 'STORE_CLOSED')) {
        throw closedError(ctx.options.gate?.closed(new URL(ctx.plan.origin).hostname) ?? null);
      }
      log = session.log;
      // Scripts whose calls to hosts we refuse (analytics, apps' telemetry) log “Failed to
      // fetch”: our sandbox's doing, not the store's.
      const refused = session.log.blockedRequests.some(
        (entry) => entry.reason === 'NOT_ALLOWED' || entry.reason === 'TELEMETRY',
      );
      const errors = [
        ...session.log.pageErrors.map((e) => `Uncaught: ${e}`),
        ...session.log.consoleErrors
          .filter((e) => !(refused && e.text.includes('Failed to fetch')))
          .map((e) => `${e.text} (${e.url})`),
      ];
      return {
        status: errors.length === 0 ? 'PASSED' : 'FAILED',
        preconditions: `${pages.length} sampled pages`,
        pageUrl: pages[0]?.url ?? null,
        target: 'window console',
        action: 'Load each page, scroll it and wait for the network to settle',
        expected: 'No uncaught exceptions or console errors',
        actual: errors.length === 0 ? 'None' : `${errors.length} errors`,
        failureReason:
          errors.length === 0 ? null : 'Scripts reported errors while the pages loaded',
        details: errors,
      };
    },
  );
  const sessionLog: SessionLog = log ?? emptyLog();
  const failed = sessionLog.failedRequests.map((r) => `${r.status ?? 'network error'} ${r.url}`);
  const requests: UxTestResult = {
    ...visit,
    testId: 'page.failed_requests',
    name: 'Page resources load',
    target: 'network requests',
    expected: 'Every requested resource loads (no 4xx/5xx or network errors)',
    actual: failed.length === 0 ? 'All resources loaded' : `${failed.length} failed`,
    status: visit.status === 'ERRORED' ? 'ERRORED' : failed.length === 0 ? 'PASSED' : 'FAILED',
    failureReason: failed.length === 0 ? null : 'Some resources failed to load',
    details: failed.slice(0, DETAILS),
  };
  return [visit, requests, accessibilityResult(ctx, visit, scans)];
}

/** Accessibility essentials (P9-06), from the scans of the page-health visit. */
function accessibilityResult(ctx: Ctx, visit: UxTestResult, scans: A11yScan[]): UxTestResult {
  const report = accessibilityReport(scans, ctx.plan.origin, ctx.plan.desktop.name);
  const critical = report.violations.filter((violation) => violation.impact === 'critical');
  const serious = report.violations.length - critical.length;
  const base = {
    ...visit,
    testId: 'a11y.violations' as const,
    name: 'Accessibility essentials (axe-core)',
    target: 'axe-core WCAG 2 A/AA rules',
    action: 'Scan each page with axe-core (the home page also at phone width)',
    expected: 'No critical or serious accessibility violations',
  };
  if (visit.status === 'ERRORED' || scans.length === 0) {
    return {
      ...base,
      status: 'ERRORED',
      actual: visit.status === 'ERRORED' ? visit.actual : 'The pages couldn’t be scanned',
      details: [],
      accessibility: null,
    };
  }
  return {
    ...base,
    status: report.violations.length === 0 ? 'PASSED' : 'FAILED',
    preconditions: `${scans.length} page views scanned`,
    actual:
      report.violations.length === 0
        ? 'None'
        : `${critical.length} critical and ${serious} serious rules broken`,
    failureReason:
      report.violations.length === 0
        ? null
        : 'People using screen readers, keyboards or zoom hit barriers',
    details: report.violations.map(violationLine).slice(0, DETAILS),
    accessibility: report,
  };
}

const SEARCH_STEP = { testId: 'search.results', name: 'Search finds a real product' } as const;

async function searchResults(ctx: Ctx): Promise<UxTestResult> {
  const { searchTerm } = ctx.plan;
  return inSession(
    ctx,
    ctx.plan.desktop,
    SEARCH_STEP.testId,
    SEARCH_STEP.name,
    async ({ page }) => {
      if (searchTerm === null) {
        return skipped('A product to search for', 'The audit found no product page');
      }
      const url = `${ctx.plan.origin}/search?q=${encodeURIComponent(searchTerm)}`;
      const response = await gotoUnblocked(page, url, ctx.options.gate);
      await dismissOverlays(page);
      const hits = await page.$$eval(
        'main a[href*="/products/"], [role="main"] a[href*="/products/"]',
        (links) => new Set(links.map((a) => (a as HTMLAnchorElement).pathname)).size,
      );
      return {
        status: hits > 0 ? 'PASSED' : 'FAILED',
        preconditions: `Search term “${searchTerm}” taken from a product title`,
        pageUrl: url,
        target: 'main a[href*="/products/"]',
        action: `Search for “${searchTerm}”`,
        expected: 'At least one product result',
        actual:
          response && response.status() >= 400
            ? `Search page answered ${response.status()}`
            : `${hits} product results`,
        failureReason: hits > 0 ? null : 'A term from a real product title returns no products',
        details: [],
      };
    },
  );
}

const VARIANT_STEPS = {
  'variant.matrix': 'Picking a variant shows that variant',
  'variant.price': 'Variant price is shown',
  'variant.availability': 'Add to cart follows stock',
  'variant.url': 'Variant links work',
  'variant.image': 'Variant photo is shown',
} as const satisfies Partial<Record<UxTestId, string>>;
type VariantStep = keyof typeof VARIANT_STEPS;

const variantName = (row: VariantRow) => `${row.variant} (variant ${row.variantId})`;

/** What went wrong for one variant in one respect, for the test's detail lines. */
function variantProblem(row: VariantRow, key: keyof VariantRow['checks']): string {
  const shown = row.shown;
  switch (key) {
    case 'price':
      return `${variantName(row)}: shows “${shown?.price ?? 'no price'}”, expected ${row.expected.price}${row.expected.currency ? ` ${row.expected.currency}` : ''}`;
    case 'availability':
      return row.expected.available
        ? `${variantName(row)}: add to cart is disabled, but the variant is in stock`
        : `${variantName(row)}: add to cart is enabled, but the variant is sold out`;
    case 'url':
      return `${variantName(row)}: the link stays ${shown?.url ?? '—'} (no ?variant=${row.variantId})`;
    default:
      return `${variantName(row)}: shows ${shown?.image?.split('?')[0]?.split('/').pop() ?? 'no photo'}, expected ${row.expected.image?.split('?')[0]?.split('/').pop() ?? '—'}`;
  }
}

/**
 * Variant matrix (P9-01): picks each variant of a few products like a shopper and checks that the
 * page follows; one result carries the matrix, one per respect (price, stock, link, photo) feeds
 * the rules.
 */
async function variantJourneys(ctx: Ctx): Promise<UxTestResult[]> {
  const plans = (ctx.plan.variantProducts ?? []).slice(0, MAX_VARIANT_PRODUCTS);
  const matrix: VariantMatrix = { rows: [], deepLinks: [], skipped: [] };
  const overall = await inSession(
    ctx,
    ctx.plan.desktop,
    'variant.matrix',
    VARIANT_STEPS['variant.matrix'],
    async ({ page }) => {
      if (plans.length === 0) {
        return skipped(
          'A product page with several variants',
          'No product with several variants was sampled',
        );
      }
      // A second attempt (after a block) starts over.
      matrix.rows.length = 0;
      matrix.deepLinks.length = 0;
      matrix.skipped.length = 0;
      for (const plan of plans) {
        const result = await checkProductVariants(page, plan, {
          open: (target, url) => open(ctx, target, url),
        });
        matrix.rows.push(...result.rows);
        if (result.deepLink) {
          matrix.deepLinks.push(result.deepLink);
        }
        if (result.skipped) {
          matrix.skipped.push({ productUrl: plan.url, reason: result.skipped });
        }
      }
      const failing = matrix.rows.filter((row) => Object.values(row.checks).includes('FAIL'));
      const badLinks = matrix.deepLinks.filter(
        (link) => !link.preselected || link.price === 'FAIL',
      );
      const judged = matrix.rows.filter((row) => row.shown !== null);
      return {
        status:
          judged.length === 0
            ? 'SKIPPED'
            : failing.length + badLinks.length > 0
              ? 'FAILED'
              : 'PASSED',
        preconditions: `${plans.length} product pages, up to 8 variants each`,
        pageUrl: plans[0]?.url ?? null,
        target: 'variant picker',
        action: 'Pick each variant like a shopper; open a ?variant= link',
        expected: 'Price, link, stock state and photo follow the picked variant',
        actual:
          judged.length === 0
            ? (matrix.skipped[0]?.reason ?? 'No variant could be picked')
            : `${failing.length} of ${judged.length} variants and ${badLinks.length} of ${matrix.deepLinks.length} links wrong`,
        failureReason:
          failing.length + badLinks.length > 0
            ? 'The product page doesn’t follow the selected variant'
            : null,
        details: [
          ...matrix.skipped.map((entry) => `${entry.productUrl}: ${entry.reason}`),
          ...matrix.rows.flatMap((row) => (row.note ? [`${variantName(row)}: ${row.note}`] : [])),
        ],
      };
    },
  );
  const aspect = (
    testId: VariantStep,
    key: keyof VariantRow['checks'],
    expected: string,
    failureReason: string,
  ): UxTestResult => {
    const judged = matrix.rows.filter((row) => row.checks[key] !== 'NA');
    const failed = judged.filter((row) => row.checks[key] === ('FAIL' satisfies VariantCheck));
    const details = failed.map((row) => variantProblem(row, key));
    let total = judged.length;
    if (key === 'url') {
      // A shared or advertised `?variant=` link must open on that variant.
      total += matrix.deepLinks.length;
      for (const link of matrix.deepLinks.filter((entry) => !entry.preselected)) {
        details.push(`?variant=${link.variantId} (${link.variant}) opens another variant`);
      }
    }
    const status: UxTestResult['status'] =
      overall.status === 'ERRORED'
        ? 'ERRORED'
        : total === 0
          ? 'SKIPPED'
          : details.length > 0
            ? 'FAILED'
            : 'PASSED';
    return {
      ...overall,
      testId,
      name: VARIANT_STEPS[testId],
      status,
      expected,
      actual: status === 'ERRORED' ? overall.actual : `${details.length} of ${total} checks wrong`,
      failureReason: status === 'FAILED' ? failureReason : overall.failureReason,
      screenshot: null,
      details: details.slice(0, DETAILS),
      matrix: null,
    };
  };
  return [
    { ...overall, matrix: matrix.rows.length + matrix.skipped.length > 0 ? matrix : null },
    aspect(
      'variant.price',
      'price',
      'The price shown is the picked variant’s',
      'The page shows another price than the variant costs',
    ),
    aspect(
      'variant.availability',
      'availability',
      'Add to cart is enabled for variants in stock and disabled for sold-out ones',
      'Add to cart doesn’t match the variant’s stock',
    ),
    aspect(
      'variant.url',
      'url',
      'The link follows the picked variant, and a ?variant= link opens that variant',
      'Links don’t follow the selected variant',
    ),
    aspect(
      'variant.image',
      'image',
      'A variant with its own photo shows it when picked',
      'The photo doesn’t change to the picked variant’s',
    ),
  ];
}

/** What only a shop has: searching it, its collections, variants, forms and cart. */
const SHOP_STEPS: readonly { testId: UxTestId; name: string }[] = [
  SEARCH_STEP,
  ...COLLECTION_STEPS,
  ...Object.entries(VARIANT_STEPS).map(([testId, name]) => ({
    testId: testId as VariantStep,
    name,
  })),
  ...FORM_STEPS,
  ...CART_STEPS,
];

/** Journeys through a shop. Without one they aren't walked, and nothing about them can be broken. */
async function shopJourneys(ctx: Ctx): Promise<UxTestResult[]> {
  if (!ctx.plan.shop) {
    return SHOP_STEPS.map((step) => ({
      ...step,
      viewport: ctx.plan.desktop.name,
      durationMs: 0,
      screenshot: null,
      ...skipped('A shop', 'This site has no shop: the audit found no product or collection'),
      absent: true,
    }));
  }
  return [
    await searchResults(ctx),
    ...(await collectionJourneys(ctx)),
    ...(await variantJourneys(ctx)),
    ...(await formJourneys(ctx)),
    // Last: changing the cart is what brings up a store's bot check, and everything else is
    // judged by then (D-054).
    ...(await cartJourneys(ctx)),
  ];
}

/**
 * UX Basic (P5-06): the core shopping interactions, each verified by its business outcome, in
 * isolated contexts, one at a time per store (P5-07 politeness and safety).
 */
export async function runUxTests(
  browser: Browser,
  plan: UxPlan,
  options: UxRunOptions,
): Promise<UxTestResult[]> {
  const ctx: Ctx = { browser, plan, options, waited: { ms: 0 } };
  return [
    ...(await pageHealth(ctx)),
    await linksResolve(ctx),
    await mobileMenu(ctx),
    ...(await navigationJourneys(ctx)),
    ...(await shopJourneys(ctx)),
  ];
}
