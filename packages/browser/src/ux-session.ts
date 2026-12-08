import type { Browser, Page } from 'playwright-core';
import { gotoUnblocked, StoreBlockedError } from './blocked.js';
import { openSession, type PageSession, type ViewportSpec } from './session.js';
import { dismissOverlays, PAGE_FETCH_MS, waitForQuietNetwork } from './stabilize.js';
import type { UxPlan, UxRunOptions, UxTestId, UxTestResult } from './ux-types.js';

/** How the UX journeys run: isolated sessions, outcome-checked, never past the checkout redirect. */

export const DETAILS = 20;
/** How long one journey session may run before it is closed and its unfinished steps reported. */
const SESSION_MS = 4 * 60_000;
export const CHECKOUT = /\/checkouts?(\/|$|\?)|checkout\.shopify\.com|\/cart\/checkout/i;
/**
 * What journeys may POST to: cart endpoints, and the Storefront API that themes and the platform's
 * own components read from on every page (menus, recommendations). Every other POST (contact,
 * account, newsletter forms) is refused.
 */
const ALLOWED_POSTS =
  /^\/(?:cart\/(?:add|change|clear|update)(?:\.js)?|cart|api\/(?:unstable|\d{4}-\d{2})\/graphql\.json)$/i;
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

export interface Ctx {
  browser: Browser;
  plan: UxPlan;
  options: UxRunOptions;
}

export type Outcome = Omit<
  UxTestResult,
  'testId' | 'name' | 'viewport' | 'durationMs' | 'screenshot'
>;

export const skipped = (preconditions: string, reason: string): Outcome => ({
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

/** A test the session broke off before (blocked by the store, or an error): nothing was judged. */
function unfinished(error: unknown, pageUrl: string | null): Outcome {
  const blocked = error instanceof StoreBlockedError;
  return {
    status: 'ERRORED',
    preconditions: '',
    pageUrl,
    target: null,
    action: '',
    expected: '',
    actual: blocked ? 'Blocked by the store' : 'The test could not finish',
    failureReason:
      error instanceof Error ? (error.message.split('\n')[0] ?? 'Error').slice(0, 300) : 'Error',
    details: [],
  };
}

const screenshotOf = (page: Page): Promise<Buffer | null> =>
  page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' }).catch(() => null);

/**
 * Ends a journey that runs past `SESSION_MS`: closing its page makes whatever it waits on fail,
 * so one stuck page can't hold the UX job forever.
 */
function withDeadline<T>(work: Promise<T>, session: PageSession): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(`The journey took longer than ${SESSION_MS / 60_000} minutes and was stopped`),
      );
      void session.page.close().catch(() => undefined);
    }, SESSION_MS);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/** A fresh journey session; whatever happens, its cart is emptied and it is closed. */
async function withSession<T>(
  ctx: Ctx,
  viewport: ViewportSpec,
  run: (session: PageSession) => Promise<T>,
): Promise<T> {
  const session = await openSession(ctx.browser, {
    viewport,
    proxyUrl: ctx.options.proxyUrl,
    isAllowedHost: ctx.options.isAllowedHost,
    isForbidden: isForbiddenUx,
    userAgent: ctx.options.userAgent,
    ...(ctx.options.cookies ? { cookies: ctx.options.cookies } : {}),
    ...(ctx.options.gate ? { gate: ctx.options.gate } : {}),
    ...(ctx.options.assetCache ? { assetCache: ctx.options.assetCache } : {}),
  });
  session.page.setDefaultTimeout(20_000);
  try {
    return await run(session);
  } finally {
    await clearCart(session, ctx.plan.origin).catch(() => undefined);
    await session.close().catch(() => undefined);
  }
}

/** One test in its own session; the screenshot shows where it ended. */
export function inSession(
  ctx: Ctx,
  viewport: ViewportSpec,
  testId: UxTestId,
  name: string,
  body: (session: PageSession) => Promise<Outcome>,
): Promise<UxTestResult> {
  const started = performance.now();
  return withSession(ctx, viewport, async (session) => {
    let outcome: Outcome;
    try {
      outcome = await withDeadline(body(session), session);
    } catch (error) {
      outcome = unfinished(error, session.page.url() || null);
    }
    return {
      testId,
      name,
      viewport: viewport.name,
      durationMs: Math.round(performance.now() - started),
      screenshot: await screenshotOf(session.page),
      ...outcome,
      details: outcome.details.slice(0, DETAILS),
    };
  });
}

/** Records one step's outcome (with a screenshot of the page as it is now). */
export type RecordStep = (testId: UxTestId, outcome: Outcome) => Promise<void>;

/**
 * Several tests in one session, for a journey whose steps build on each other (the cart: one item
 * added once, then changed step by step). Each step is recorded with its own screenshot and time;
 * steps the session never reached are reported as unfinished (or not run).
 */
export function inSessionSteps(
  ctx: Ctx,
  viewport: ViewportSpec,
  steps: readonly { testId: UxTestId; name: string }[],
  body: (session: PageSession, record: RecordStep) => Promise<void>,
): Promise<UxTestResult[]> {
  return withSession(ctx, viewport, async (session) => {
    const recorded = new Map<UxTestId, UxTestResult>();
    let last = performance.now();
    const record: RecordStep = async (testId, outcome) => {
      const step = steps.find((candidate) => candidate.testId === testId);
      if (!step || recorded.has(testId)) {
        return;
      }
      const screenshot = await screenshotOf(session.page);
      const now = performance.now();
      recorded.set(testId, {
        testId,
        name: step.name,
        viewport: viewport.name,
        durationMs: Math.round(now - last),
        screenshot,
        ...outcome,
        details: outcome.details.slice(0, DETAILS),
      });
      last = now;
    };
    let stopped: Outcome | null = null;
    try {
      await withDeadline(body(session, record), session);
    } catch (error) {
      stopped = unfinished(error, session.page.url() || null);
    }
    const screenshot = stopped ? await screenshotOf(session.page) : null;
    return steps.map(
      (step) =>
        recorded.get(step.testId) ?? {
          testId: step.testId,
          name: step.name,
          viewport: viewport.name,
          durationMs: 0,
          screenshot,
          ...(stopped ?? skipped('', 'The journey ended before this step')),
        },
    );
  });
}

/**
 * Leaves nothing behind on the store: a context that got a cart empties it, from the page (like
 * the theme would), whatever page the journey ended on.
 */
async function clearCart(session: PageSession, origin: string): Promise<void> {
  const cookies = await session.context.cookies(origin);
  if (!cookies.some((cookie) => cookie.name === 'cart')) {
    return;
  }
  if (new URL(session.page.url()).origin !== origin) {
    await session.page.goto(`${origin}/cart.js`, { waitUntil: 'commit' });
  }
  await session.page.evaluate(async (timeoutMs) => {
    await fetch('/cart/clear.js', { method: 'POST', signal: AbortSignal.timeout(timeoutMs) });
  }, PAGE_FETCH_MS);
}

/** Loads a page like a shopper; throws `StoreBlockedError` when the store blocks it. */
export async function open(ctx: Ctx, page: Page, url: string): Promise<void> {
  await gotoUnblocked(page, url, ctx.options.gate);
  await dismissOverlays(page);
  await waitForQuietNetwork(page, 300, 3_000);
}
