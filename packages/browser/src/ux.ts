import type { Browser } from 'playwright-core';
import { gotoUnblocked, StoreBlockedError } from './blocked.js';
import { cartJourneys, emptyCart } from './cart.js';
import { collectionJourneys } from './collection.js';
import type { SessionLog } from './session.js';
import { dismissOverlays, PAGE_FETCH_MS, stabilize } from './stabilize.js';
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
export type { UxPlan, UxRunOptions, UxTestId, UxTestResult } from './ux-types.js';

const MENU_TOGGLES = [
  'header summary[aria-label*="menu" i]',
  'header button[aria-label*="menu" i]',
  'header [aria-controls][aria-expanded]',
  'header [class*="menu-toggle" i]',
  'header [class*="hamburger" i]',
  'button[aria-label*="menu" i]',
];

/** Visits the sampled templates once and judges console errors and failed requests from it. */
async function pageHealth(ctx: Ctx): Promise<UxTestResult[]> {
  const pages = ctx.plan.pages.slice(0, 6);
  let log: SessionLog | null = null;
  const visit = await inSession(
    ctx,
    ctx.plan.desktop,
    'page.console_errors',
    'No console errors on key pages',
    async (session) => {
      for (const entry of pages) {
        await open(ctx, session.page, entry.url).catch((error: unknown) => {
          // A page that didn't load is the failed-requests test's; a blocked one judges nothing.
          if (error instanceof StoreBlockedError) {
            throw error;
          }
        });
        await stabilize(session.page, 4_000);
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
  const sessionLog: SessionLog = log ?? {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    blockedRequests: [],
  };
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
  return [visit, requests];
}

/** A link check's answer for links that redirect off the hosts this audit may load. */
const LEAVES_STORE = -1;

async function linksResolve(ctx: Ctx): Promise<UxTestResult> {
  return inSession(
    ctx,
    ctx.plan.desktop,
    'nav.links_resolve',
    'Header and footer links work',
    async ({ page }) => {
      await open(ctx, page, `${ctx.plan.origin}/`);
      const hrefs = await page.$$eval('header a[href], footer a[href]', (links) =>
        [...new Set(links.map((a) => (a as HTMLAnchorElement).href))].filter((href) =>
          href.startsWith('http'),
        ),
      );
      const internal = hrefs
        .filter((href) => ctx.options.isAllowedHost(new URL(href).hostname))
        .slice(0, 30);
      if (internal.length === 0) {
        return skipped('Header/footer links on the home page', 'No header or footer links found');
      }
      const broken: string[] = [];
      const leaving: string[] = [];
      let throttled = 0;
      for (const href of internal) {
        // Asked from the page, like a shopper's browser (D-046), and paced like page loads.
        await ctx.options.gate?.navigation(new URL(href).hostname);
        const status = await page.evaluate(
          async ({ url, leavesStore, timeoutMs }) => {
            const ask = (method: string, redirect: RequestRedirect) =>
              fetch(url, {
                method,
                redirect,
                credentials: 'include',
                signal: AbortSignal.timeout(timeoutMs),
              });
            try {
              let response = await ask('HEAD', 'manual');
              if (response.type === 'opaqueredirect') {
                try {
                  response = await ask('HEAD', 'follow');
                } catch {
                  // The redirect leaves the hosts this audit may load (e.g. the platform's sign-in).
                  return leavesStore;
                }
              }
              // Some servers don't answer HEAD: ask for the page then.
              return response.status === 405
                ? (await ask('GET', 'follow')).status
                : response.status;
            } catch {
              return 0;
            }
          },
          { url: href, leavesStore: LEAVES_STORE, timeoutMs: PAGE_FETCH_MS },
        );
        if (status === LEAVES_STORE) {
          leaving.push(href);
        } else if (status === 429) {
          throttled += 1;
        } else if (status === 0 || status >= 400) {
          broken.push(`${status || 'network error'} ${href}`);
        }
      }
      // Links the store refused to answer weren't checked: say so rather than call them broken.
      if (throttled > 0 && broken.length === 0) {
        throw new StoreBlockedError(
          `rate limited, HTTP 429 for ${throttled} of ${internal.length} links`,
        );
      }
      return {
        status: broken.length === 0 ? 'PASSED' : 'FAILED',
        preconditions: 'Home page header and footer',
        pageUrl: `${ctx.plan.origin}/`,
        target: 'header a, footer a',
        action: `Follow ${internal.length} internal navigation links`,
        expected: 'Every link resolves (status below 400)',
        actual:
          (broken.length === 0
            ? `${internal.length - leaving.length} links resolve`
            : `${broken.length} of ${internal.length} broken`) +
          (leaving.length > 0 ? `; ${leaving.length} lead off the store (not followed)` : ''),
        failureReason: broken.length === 0 ? null : 'Navigation links lead to errors',
        details: [...broken, ...leaving.map((href) => `leads off the store: ${href}`)],
      };
    },
  );
}

async function mobileMenu(ctx: Ctx): Promise<UxTestResult> {
  return inSession(
    ctx,
    ctx.plan.mobile,
    'nav.mobile_menu',
    'Mobile menu opens and lists links',
    async ({ page }) => {
      await open(ctx, page, `${ctx.plan.origin}/`);
      const visibleLinks = () =>
        page.$$eval(
          'a[href]',
          (links) =>
            links.filter((a) => {
              const r = a.getBoundingClientRect();
              const s = getComputedStyle(a);
              return (
                r.width > 0 &&
                r.height > 0 &&
                r.right > 0 &&
                r.left < window.innerWidth &&
                s.visibility !== 'hidden' &&
                Number(s.opacity) > 0
              );
            }).length,
        );
      let toggle = null;
      let selector: string | null = null;
      for (const candidate of MENU_TOGGLES) {
        const locator = page.locator(candidate).first();
        if (await locator.isVisible().catch(() => false)) {
          toggle = locator;
          selector = candidate;
          break;
        }
      }
      if (!toggle) {
        return {
          status: 'FAILED',
          preconditions: 'Home page at mobile width',
          pageUrl: `${ctx.plan.origin}/`,
          target: MENU_TOGGLES.join(', '),
          action: 'Look for the menu button',
          expected: 'A visible menu button in the header',
          actual: 'No menu button found',
          failureReason: 'Shoppers on phones have no way to open the navigation',
          details: [],
        };
      }
      const before = await visibleLinks();
      await toggle.click();
      await page.waitForTimeout(400);
      const after = await visibleLinks();
      const opened = after >= before + 2;
      return {
        status: opened ? 'PASSED' : 'FAILED',
        preconditions: 'Home page at mobile width',
        pageUrl: `${ctx.plan.origin}/`,
        target: selector,
        action: 'Tap the menu button',
        expected: 'The menu opens and shows navigation links',
        actual: `${before} visible links before, ${after} after`,
        failureReason: opened ? null : 'Tapping the menu button did not reveal navigation links',
        details: [],
      };
    },
  );
}

async function searchResults(ctx: Ctx): Promise<UxTestResult> {
  return inSession(
    ctx,
    ctx.plan.desktop,
    'search.results',
    'Search finds a real product',
    async ({ page }) => {
      const url = `${ctx.plan.origin}/search?q=${encodeURIComponent(ctx.plan.searchTerm)}`;
      const response = await gotoUnblocked(page, url, ctx.options.gate);
      await dismissOverlays(page);
      const hits = await page.$$eval(
        'main a[href*="/products/"], [role="main"] a[href*="/products/"]',
        (links) => new Set(links.map((a) => (a as HTMLAnchorElement).pathname)).size,
      );
      return {
        status: hits > 0 ? 'PASSED' : 'FAILED',
        preconditions: `Search term “${ctx.plan.searchTerm}” taken from a product title`,
        pageUrl: url,
        target: 'main a[href*="/products/"]',
        action: `Search for “${ctx.plan.searchTerm}”`,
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
    'Picking a variant shows that variant',
    async ({ page }) => {
      if (plans.length === 0) {
        return skipped(
          'A product page with several variants',
          'No product with several variants was sampled',
        );
      }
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
    testId: UxTestId,
    name: string,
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
      name,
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
      'Variant price is shown',
      'price',
      'The price shown is the picked variant’s',
      'The page shows another price than the variant costs',
    ),
    aspect(
      'variant.availability',
      'Add to cart follows stock',
      'availability',
      'Add to cart is enabled for variants in stock and disabled for sold-out ones',
      'Add to cart doesn’t match the variant’s stock',
    ),
    aspect(
      'variant.url',
      'Variant links work',
      'url',
      'The link follows the picked variant, and a ?variant= link opens that variant',
      'Links don’t follow the selected variant',
    ),
    aspect(
      'variant.image',
      'Variant photo is shown',
      'image',
      'A variant with its own photo shows it when picked',
      'The photo doesn’t change to the picked variant’s',
    ),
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
  const ctx: Ctx = { browser, plan, options };
  return [
    ...(await pageHealth(ctx)),
    await linksResolve(ctx),
    await mobileMenu(ctx),
    await searchResults(ctx),
    ...(await collectionJourneys(ctx)),
    ...(await cartJourneys(ctx)),
    ...(await variantJourneys(ctx)),
    await emptyCart(ctx),
  ];
}
