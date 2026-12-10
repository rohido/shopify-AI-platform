import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { gotoUnblocked, StoreBlockedError } from './blocked.js';
import {
  openSession,
  type PageSession,
  type SessionOptions,
  type ViewportSpec,
} from './session.js';
import { dismissOverlays, PAGE_FETCH_MS, waitForQuietNetwork } from './stabilize.js';
import type { UxPlan, UxRunOptions, UxTestId, UxTestResult } from './ux-types.js';

/** How the UX journeys run: isolated sessions, outcome-checked, never past the checkout redirect. */

export const DETAILS = 20;
/** How long one journey session may run before it is closed and its unfinished steps reported. */
const SESSION_MS = 4 * 60_000;
export const CHECKOUT = /\/checkouts?(\/|$|\?)|checkout\.shopify\.com|\/cart\/checkout/i;
/** A market's language prefix in store paths (`/fr`, `/en-ca`), which theme routes carry. */
const LOCALE = '(?:/[a-z]{2}(?:-[a-z]{2,4})?)?';
/**
 * What journeys may POST to: cart endpoints, and the Storefront API that themes and the platform's
 * own components read from on every page (menus, recommendations). Other POSTs are refused,
 * except form submissions the platform is sure to refuse (`isSafeFormSubmission`).
 */
const ALLOWED_POSTS = new RegExp(
  `^${LOCALE}/(?:cart/(?:add|change|clear|update)(?:\\.js)?|cart|api/(?:unstable|\\d{4}-\\d{2})/graphql\\.json)$`,
  'i',
);
/** Where the platform's own contact and newsletter forms post. */
const FORM_POST = new RegExp(`^${LOCALE}/contact$`, 'i');
/** Contact form, newsletter signup: the platform requires a valid email for both. */
const FORM_TYPES = new Set(['contact', 'customer']);
const PAYMENT_HOSTS = /(^|\.)(shop\.app|pay\.shopify\.com|checkout\.shopify\.com)$/i;

/**
 * P9-05 safety: a form submission may reach the store only when the platform is sure to refuse
 * it: one of its own contact or newsletter forms, sent as a plain form, with every email field
 * empty or without an “@”. Never a successful submission, no customer data, no marketing email
 * (PRD §4.5).
 */
export function isSafeFormSubmission(url: URL, fields: URLSearchParams | null): boolean {
  if (!fields || !FORM_POST.test(url.pathname.replace(/\/+$/, ''))) {
    return false;
  }
  const emails = [...fields].filter(([name]) => /email/i.test(name));
  return (
    FORM_TYPES.has(fields.get('form_type') ?? '') &&
    emails.length > 0 &&
    emails.every(([, value]) => !value.includes('@'))
  );
}

/**
 * P5-07 safety: no data-bearing form submissions, no checkout or payment beyond the first
 * redirect, only cart endpoints may receive POSTs. `fields` is a POST's form body, when it is one.
 */
export function isForbiddenUx(
  url: URL,
  method: string,
  fields: URLSearchParams | null = null,
): boolean {
  if (PAYMENT_HOSTS.test(url.hostname) || CHECKOUT.test(url.pathname)) {
    return true;
  }
  return (
    method === 'POST' &&
    !ALLOWED_POSTS.test(url.pathname.replace(/\/+$/, '')) &&
    !isSafeFormSubmission(url, fields)
  );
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

/** Set once recording turned out impossible here (no ffmpeg for Chromium): sessions run without. */
let videoUnavailable = false;

/** Opens the session, recording it when a directory is given; without ffmpeg, unrecorded. */
async function openRecorded(
  browser: Browser,
  options: SessionOptions,
  videoDir: string | null,
): Promise<PageSession> {
  if (!videoDir) {
    return openSession(browser, options);
  }
  try {
    return await openSession(browser, { ...options, recordVideo: { dir: videoDir } });
  } catch (error) {
    if (!/ffmpeg/i.test(String(error))) {
      throw error;
    }
    videoUnavailable = true;
    return openSession(browser, options);
  }
}

/**
 * A fresh journey session; whatever happens, its cart is emptied and it is closed. With a video
 * directory the session is recorded, and the video goes with the session's failed results only
 * (P9-07); every recording is deleted from the directory.
 */
async function withSession<T>(
  ctx: Ctx,
  viewport: ViewportSpec,
  run: (session: PageSession) => Promise<T>,
  failedIn: (value: T) => UxTestResult[],
): Promise<T> {
  const videoDir =
    ctx.options.videoDir && !videoUnavailable
      ? await mkdtemp(join(ctx.options.videoDir, 'session-'))
      : null;
  try {
    const session = await openRecorded(
      ctx.browser,
      {
        viewport,
        proxyUrl: ctx.options.proxyUrl,
        isAllowedHost: ctx.options.isAllowedHost,
        isForbidden: isForbiddenUx,
        userAgent: ctx.options.userAgent,
        ...(ctx.options.cookies ? { cookies: ctx.options.cookies } : {}),
        ...(ctx.options.gate ? { gate: ctx.options.gate } : {}),
        ...(ctx.options.assetCache ? { assetCache: ctx.options.assetCache } : {}),
      },
      videoDir,
    );
    session.page.setDefaultTimeout(20_000);
    const video = session.page.video();
    let value: T;
    try {
      value = await run(session);
    } finally {
      await clearCart(session, ctx.plan.origin).catch(() => undefined);
      // Closing the context finishes the recording.
      await session.close().catch(() => undefined);
    }
    const failed = failedIn(value);
    if (video && failed.length > 0) {
      const recording = await video
        .path()
        .then((path) => readFile(path))
        .catch(() => null);
      for (const result of failed) {
        result.video = recording;
      }
    }
    return value;
  } finally {
    if (videoDir) {
      await rm(videoDir, { recursive: true, force: true });
    }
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
  return withSession(
    ctx,
    viewport,
    async (session) => {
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
    },
    failedOnly,
  );
}

/** The session's failed results: the ones that keep its video. */
function failedOnly(value: UxTestResult | UxTestResult[]): UxTestResult[] {
  return (Array.isArray(value) ? value : [value]).filter((result) => result.status === 'FAILED');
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
  return withSession(
    ctx,
    viewport,
    async (session) => {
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
    },
    failedOnly,
  );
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
