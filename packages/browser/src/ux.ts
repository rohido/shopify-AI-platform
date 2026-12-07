import type { SafeFetcher } from '@qa/crawler';
import type { Browser, Page } from 'playwright-core';
import type { AssetCache } from './asset-cache.js';
import { gotoUnblocked, StoreBlockedError } from './blocked.js';
import type { HostGate } from './host-gate.js';
import { openSession, type PageSession, type SessionLog, type ViewportSpec } from './session.js';
import { dismissOverlays, stabilize, waitForQuietNetwork } from './stabilize.js';
import {
  checkProductVariants,
  MAX_VARIANT_PRODUCTS,
  type VariantCheck,
  type VariantMatrix,
  type VariantProductPlan,
  type VariantRow,
} from './variants.js';

/** PRD §4.7 result of one UX test: the business outcome, not "the click didn't throw". */
export interface UxTestResult {
  testId: UxTestId;
  name: string;
  viewport: string;
  status: 'PASSED' | 'FAILED' | 'SKIPPED' | 'ERRORED';
  preconditions: string;
  pageUrl: string | null;
  target: string | null;
  action: string;
  expected: string;
  actual: string;
  failureReason: string | null;
  durationMs: number;
  /** Viewport screenshot (PNG) at the end of the test. */
  screenshot: Buffer | null;
  /** Up to 20 supporting lines (broken links, console messages, failed requests). */
  details: string[];
  /** The variant matrix behind the `variant.*` tests (P9-01), on `variant.matrix` only. */
  matrix?: VariantMatrix | null;
}

export type UxTestId =
  | 'page.console_errors'
  | 'page.failed_requests'
  | 'nav.links_resolve'
  | 'nav.mobile_menu'
  | 'search.results'
  | 'cart.add_to_cart'
  | 'cart.page_line'
  | 'cart.empty_state'
  | 'checkout.reachable'
  | 'variant.matrix'
  | 'variant.price'
  | 'variant.availability'
  | 'variant.url'
  | 'variant.image';

export interface UxPlan {
  origin: string;
  /** Sampled templates; the first product page is used for cart tests. */
  pages: { url: string; pageType: string }[];
  searchTerm: string;
  desktop: ViewportSpec;
  mobile: ViewportSpec;
  /** Products whose variants are picked one by one (P9-01), with admin truth when connected. */
  variantProducts?: VariantProductPlan[];
}

export interface UxRunOptions {
  fetcher: SafeFetcher;
  isAllowedHost: (host: string) => boolean;
  userAgent: string;
  cookies?: { name: string; value: string; url: string }[];
  /** Shared per-host politeness (see `HostGate`). */
  gate?: HostGate;
  /** Shared static-file cache (see `AssetCache`). */
  assetCache?: AssetCache;
}

const DETAILS = 20;
const CHECKOUT = /\/checkouts?(\/|$|\?)|checkout\.shopify\.com|\/cart\/checkout/i;
/** Cart endpoints the tests may POST to; every other POST (contact, account, newsletter) is refused. */
const ALLOWED_POSTS = /^\/(cart\/(add|change|clear|update)(\.js)?|cart)$/i;
const PAYMENT_HOSTS = /(^|\.)(shop\.app|pay\.shopify\.com|checkout\.shopify\.com)$/i;

/**
 * P5-07 safety: no data-bearing form submissions, no checkout or payment beyond the first
 * redirect, only cart endpoints may receive POSTs.
 */
export function isForbiddenUx(url: URL, method: string): boolean {
  if (PAYMENT_HOSTS.test(url.hostname) || CHECKOUT.test(url.pathname)) {
    return true;
  }
  return method === 'POST' && !ALLOWED_POSTS.test(url.pathname.replace(/\/+$/, ''));
}

const ADD_FORM = 'form[action*="/cart/add"]';
const ADD_BUTTON = `${ADD_FORM} [type="submit"], ${ADD_FORM} button[name="add"], button[name="add"]`;
const MENU_TOGGLES = [
  'header summary[aria-label*="menu" i]',
  'header button[aria-label*="menu" i]',
  'header [aria-controls][aria-expanded]',
  'header [class*="menu-toggle" i]',
  'header [class*="hamburger" i]',
  'button[aria-label*="menu" i]',
];
const CART_LINES = '[name^="updates"], .cart-item, [data-cart-item], cart-items tr, .cart__item';
const CHECKOUT_BUTTONS = 'button[name="checkout"], input[name="checkout"], a[href*="/checkout"]';

interface Ctx {
  browser: Browser;
  plan: UxPlan;
  options: UxRunOptions;
}

type Outcome = Omit<UxTestResult, 'testId' | 'name' | 'viewport' | 'durationMs' | 'screenshot'>;

async function inSession(
  ctx: Ctx,
  viewport: ViewportSpec,
  testId: UxTestId,
  name: string,
  body: (session: PageSession) => Promise<Outcome>,
): Promise<UxTestResult> {
  const started = performance.now();
  const session = await openSession(ctx.browser, {
    viewport,
    fetcher: ctx.options.fetcher,
    isAllowedHost: ctx.options.isAllowedHost,
    isForbidden: isForbiddenUx,
    userAgent: ctx.options.userAgent,
    ...(ctx.options.cookies ? { cookies: ctx.options.cookies } : {}),
    ...(ctx.options.gate ? { gate: ctx.options.gate } : {}),
    ...(ctx.options.assetCache ? { assetCache: ctx.options.assetCache } : {}),
  });
  session.page.setDefaultTimeout(20_000);
  let outcome: Outcome;
  try {
    outcome = await body(session);
  } catch (error) {
    // Blocked by the store's rate limiting or bot protection: nothing was judged.
    const blocked = error instanceof StoreBlockedError;
    outcome = {
      status: 'ERRORED',
      preconditions: '',
      pageUrl: session.page.url() || null,
      target: null,
      action: '',
      expected: '',
      actual: blocked ? 'Blocked by the store' : 'The test could not finish',
      failureReason:
        error instanceof Error ? (error.message.split('\n')[0] ?? 'Error').slice(0, 300) : 'Error',
      details: [],
    };
  }
  const screenshot = await session.page
    .screenshot({ type: 'png', animations: 'disabled', caret: 'hide' })
    .catch(() => null);
  // Leave nothing behind on the store: empty this context's cart — through the guarded fetcher,
  // with the context's cookies, whatever page the browser ended on.
  const cookie = (await session.context.cookies(ctx.plan.origin).catch(() => []))
    .map((item) => `${item.name}=${item.value}`)
    .join('; ');
  if (cookie) {
    await ctx.options.fetcher
      .fetch(`${ctx.plan.origin}/cart/clear.js`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: '{}',
        readBody: false,
      })
      .catch(() => undefined);
  }
  await session.close().catch(() => undefined);
  return {
    testId,
    name,
    viewport: viewport.name,
    durationMs: Math.round(performance.now() - started),
    screenshot,
    ...outcome,
    details: outcome.details.slice(0, DETAILS),
  };
}

/** Loads a page like a shopper; throws `StoreBlockedError` when the store blocks it. */
async function open(ctx: Ctx, page: Page, url: string): Promise<void> {
  await gotoUnblocked(page, url, ctx.options.gate);
  await dismissOverlays(page);
  await waitForQuietNetwork(page, 300, 3_000);
}

const skipped = (preconditions: string, reason: string): Outcome => ({
  status: 'SKIPPED',
  preconditions,
  pageUrl: null,
  target: null,
  action: 'Not run',
  expected: '',
  actual: reason,
  failureReason: null,
  details: [],
});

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
      const { gate } = ctx.options;
      for (const href of internal) {
        // Each link is a page request to the store: paced like the browser's page loads.
        const host = new URL(href).hostname;
        await gate?.navigation(host);
        const request = () => ctx.options.fetcher.fetch(href, { readBody: false });
        const status = await (gate ? gate.run(host, request) : request())
          .then((r) => r.status)
          .catch(() => 0);
        if (status === 0 || status >= 400) {
          broken.push(`${status || 'network error'} ${href}`);
        }
      }
      return {
        status: broken.length === 0 ? 'PASSED' : 'FAILED',
        preconditions: 'Home page header and footer',
        pageUrl: `${ctx.plan.origin}/`,
        target: 'header a, footer a',
        action: `Follow ${internal.length} internal navigation links`,
        expected: 'Every link resolves (status below 400)',
        actual:
          broken.length === 0
            ? `${internal.length} links resolve`
            : `${broken.length} of ${internal.length} broken`,
        failureReason: broken.length === 0 ? null : 'Navigation links lead to errors',
        details: broken,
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

/** Add to cart, cart page line, checkout — one shopping journey; then the empty-cart state. */
async function cartJourney(ctx: Ctx): Promise<UxTestResult[]> {
  const product = ctx.plan.pages.find((page) => page.pageType === 'PRODUCT');
  if (!product) {
    const reason = skipped('A product page', 'No product page was sampled');
    return (['cart.add_to_cart', 'cart.page_line', 'checkout.reachable'] as const).map(
      (testId) => ({
        testId,
        name: testId,
        viewport: ctx.plan.desktop.name,
        durationMs: 0,
        screenshot: null,
        ...reason,
      }),
    );
  }
  let variantId: number | null = null;
  let productPath = '';
  const add = await inSession(
    ctx,
    ctx.plan.desktop,
    'cart.add_to_cart',
    'Add to cart puts the item in the cart',
    async ({ page }) => {
      await open(ctx, page, product.url);
      productPath = new URL(page.url()).pathname;
      const form = page.locator(ADD_FORM).first();
      if (!(await form.count())) {
        return {
          ...skipped(
            'A product page with an add-to-cart form',
            'No add-to-cart form on the product page',
          ),
          pageUrl: product.url,
        };
      }
      variantId =
        Number(
          await form
            .locator('[name="id"]')
            .first()
            .inputValue()
            .catch(() => 'NaN'),
        ) || null;
      const before = await page.evaluate(
        async () => (await (await fetch('/cart.js')).json()) as { item_count: number },
      );
      await page.locator(ADD_BUTTON).first().click();
      // The theme may navigate (cart page) or update a drawer; either way the cart is the truth.
      await page.waitForLoadState('load').catch(() => undefined);
      await waitForQuietNetwork(page, 400, 5_000);
      const cart = await page.evaluate(
        async () =>
          (await (await fetch('/cart.js')).json()) as {
            item_count: number;
            items: { variant_id: number }[];
          },
      );
      const added =
        cart.item_count === before.item_count + 1 &&
        (variantId === null || cart.items.some((item) => item.variant_id === variantId));
      return {
        status: added ? 'PASSED' : 'FAILED',
        preconditions: `Product page ${productPath}, empty cart`,
        pageUrl: product.url,
        target: ADD_BUTTON.split(', ')[0] ?? ADD_BUTTON,
        action: 'Click “Add to cart” for the selected variant',
        expected: `/cart.js item count rises by 1${variantId ? ` with variant ${variantId}` : ''}`,
        actual: `item count ${before.item_count} → ${cart.item_count}; variants in cart: ${cart.items.map((i) => i.variant_id).join(', ') || 'none'}`,
        failureReason: added ? null : 'The button responded but the cart did not change',
        details: [],
      };
    },
  );
  const line = await inSession(
    ctx,
    ctx.plan.desktop,
    'cart.page_line',
    'Cart page shows the added item',
    async ({ page }) => {
      if (add.status !== 'PASSED' || variantId === null) {
        return skipped('A successful add to cart', 'Add to cart did not pass');
      }
      await open(ctx, page, product.url);
      await page.evaluate(
        (id) =>
          fetch('/cart/add.js', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id, quantity: 1 }),
          }).then(() => undefined),
        variantId,
      );
      await open(ctx, page, `${ctx.plan.origin}/cart`);
      const lines = await page.locator(CART_LINES).count();
      const linksToProduct = await page.locator(`main a[href*="${productPath}"]`).count();
      const shown = lines > 0 || linksToProduct > 0;
      return {
        status: shown ? 'PASSED' : 'FAILED',
        preconditions: 'One item in the cart',
        pageUrl: `${ctx.plan.origin}/cart`,
        target: CART_LINES,
        action: 'Open the cart page',
        expected: 'The cart lists the item',
        actual: `${lines} cart lines, ${linksToProduct} links to the product`,
        failureReason: shown ? null : 'The cart page does not show the item that is in the cart',
        details: [],
      };
    },
  );
  const checkout = await inSession(
    ctx,
    ctx.plan.desktop,
    'checkout.reachable',
    'Checkout button reaches checkout',
    async (session) => {
      const { page } = session;
      if (add.status !== 'PASSED' || variantId === null) {
        return skipped('A successful add to cart', 'Add to cart did not pass');
      }
      await open(ctx, page, product.url);
      await page.evaluate(
        (id) =>
          fetch('/cart/add.js', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id, quantity: 1 }),
          }).then(() => undefined),
        variantId,
      );
      await open(ctx, page, `${ctx.plan.origin}/cart`);
      const button = page.locator(CHECKOUT_BUTTONS).first();
      if (!(await button.isVisible().catch(() => false))) {
        return {
          status: 'FAILED',
          preconditions: 'One item in the cart',
          pageUrl: `${ctx.plan.origin}/cart`,
          target: CHECKOUT_BUTTONS,
          action: 'Look for the checkout button',
          expected: 'A visible checkout button',
          actual: 'No checkout button found',
          failureReason: 'Shoppers cannot start checkout from the cart',
          details: [],
        };
      }
      await button.click({ noWaitAfter: true }).catch(() => undefined);
      const deadline = Date.now() + 10_000;
      let reached: string | undefined;
      while (Date.now() < deadline && !reached) {
        reached = session.log.blockedRequests.find(
          (r) => r.reason === 'FORBIDDEN' && CHECKOUT.test(r.url),
        )?.url;
        await page.waitForTimeout(200);
      }
      // Back to the cart for the evidence screenshot (the checkout itself was never loaded).
      await open(ctx, page, `${ctx.plan.origin}/cart`).catch(() => undefined);
      return {
        status: reached ? 'PASSED' : 'FAILED',
        preconditions: 'One item in the cart',
        pageUrl: `${ctx.plan.origin}/cart`,
        target: CHECKOUT_BUTTONS,
        action: 'Click checkout (the test stops at the checkout redirect — no order is placed)',
        expected: 'The browser heads to the checkout',
        actual: reached ? `Stopped at ${reached}` : 'No checkout navigation within 10 s',
        failureReason: reached ? null : 'The checkout button does not lead to checkout',
        details: [],
      };
    },
  );
  return [add, line, checkout];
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

async function emptyCart(ctx: Ctx): Promise<UxTestResult> {
  return inSession(
    ctx,
    ctx.plan.desktop,
    'cart.empty_state',
    'Empty cart explains itself',
    async ({ page }) => {
      await open(ctx, page, `${ctx.plan.origin}/cart`);
      const lines = await page.locator(CART_LINES).count();
      const text = (await page.locator('main, [role="main"], body').first().textContent()) ?? '';
      const explained = lines === 0 && /empty|no items|nothing in your cart/i.test(text);
      return {
        status: explained ? 'PASSED' : 'FAILED',
        preconditions: 'A new visitor with an empty cart',
        pageUrl: `${ctx.plan.origin}/cart`,
        target: 'main',
        action: 'Open the cart page',
        expected: 'An empty-cart message and no line items',
        actual:
          lines > 0
            ? `${lines} line items shown`
            : explained
              ? 'Empty-cart message shown'
              : 'No empty-cart message',
        failureReason: explained
          ? null
          : 'Visitors with an empty cart get no explanation or next step',
        details: [],
      };
    },
  );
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
    ...(await cartJourney(ctx)),
    ...(await variantJourneys(ctx)),
    await emptyCart(ctx),
  ];
}
