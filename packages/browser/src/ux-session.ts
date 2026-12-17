import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { closedError, gotoUnblocked, StoreBlockedError, StorefrontLockedError } from './blocked.js';
import {
  openSession,
  type PageSession,
  type SessionCookie,
  type SessionOptions,
  type ViewportSpec,
} from './session.js';
import {
  dismissOverlays,
  PAGE_FETCH_MS,
  waitForFirstScreen,
  waitForQuietNetwork,
} from './stabilize.js';
import type { UxPlan, UxRunOptions, UxTestId, UxTestResult } from './ux-types.js';
import { within } from './within.js';

/** How the UX journeys run: isolated sessions, outcome-checked, never past the checkout redirect. */

export const DETAILS = 20;
/** How long one journey session may run before it is closed and its unfinished steps reported. */
const SESSION_MS = 4 * 60_000;
/** How long emptying a journey's cart may take, the pause before it included. */
const CLEAR_MS = 60_000;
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
  /** Time spent waiting on purpose (`beforeCartWrite`): no journey's fault. */
  waited: { ms: number };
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
export function unfinished(error: unknown, pageUrl: string | null): Outcome {
  const blocked = error instanceof StoreBlockedError;
  return {
    status: 'ERRORED',
    // A locked storefront needs its password, not patience.
    blocked: blocked && !(error instanceof StorefrontLockedError),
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

/** Where a journey's working time is counted from: its start, or its latest finished step. */
interface Progress {
  at: number;
  /** `ctx.waited.ms` at that moment. */
  waited: number;
}

const progressNow = (ctx: Ctx): Progress => ({ at: performance.now(), waited: ctx.waited.ms });

/**
 * Ends a journey that works longer than `SESSION_MS` without finishing a step, time waited on
 * purpose not counted: closing its page makes whatever it waits on fail, so one stuck page can't
 * hold the UX job forever, while a long journey that keeps making progress may go on.
 */
function withDeadline<T>(
  ctx: Ctx,
  work: Promise<T>,
  session: PageSession,
  progress: Progress,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    const check = () => {
      const worked = performance.now() - progress.at - (ctx.waited.ms - progress.waited);
      if (worked < SESSION_MS) {
        timer = setTimeout(check, SESSION_MS - worked);
        return;
      }
      reject(
        new Error(
          `The journey went ${SESSION_MS / 60_000} minutes without finishing a step and was stopped`,
        ),
      );
      void session.page.close().catch(() => undefined);
    };
    check();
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
 * A fresh journey session; whatever happens, its cart is emptied and it is closed. When the store
 * won't let the cart be emptied (it refused the audit meanwhile), the next attempt comes back as
 * the same visitor and empties it first. With a video directory the session is recorded, and the
 * video goes with the session's failed results only (P9-07); every recording is deleted from the
 * directory.
 */
async function withSession(
  ctx: Ctx,
  viewport: ViewportSpec,
  attempts: Pick<Attempts, 'visitor' | 'leave'>,
  run: (session: PageSession) => Promise<UxTestResult[]>,
): Promise<UxTestResult[]> {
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
        cookies: [...(ctx.options.cookies ?? []), ...attempts.visitor],
        ...(ctx.options.gate ? { gate: ctx.options.gate } : {}),
        ...(ctx.options.assetCache ? { assetCache: ctx.options.assetCache } : {}),
        ...(ctx.options.storeHeaders ? { storeHeaders: ctx.options.storeHeaders } : {}),
      },
      videoDir,
    );
    session.page.setDefaultTimeout(20_000);
    const video = session.page.video();
    const clear = () =>
      within(
        CLEAR_MS,
        clearCart(session, ctx.plan.origin, () => beforeCartWrite(ctx)),
        'The page didn’t let its cart be emptied',
      );
    let results: UxTestResult[];
    try {
      if (attempts.visitor.length > 0) {
        await clear().catch(() => undefined);
      }
      results = await run(session);
    } finally {
      const emptied = await clear().then(
        () => true,
        () => false,
      );
      attempts.leave(emptied ? [] : await session.context.cookies(ctx.plan.origin).catch(() => []));
      // Closing the context finishes the recording.
      await session.close().catch(() => undefined);
    }
    const failed = results.filter((result) => result.status === 'FAILED');
    if (video && failed.length > 0) {
      const recording = await video
        .path()
        .then((path) => readFile(path))
        .catch(() => null);
      for (const result of failed) {
        result.video = recording;
      }
    }
    return results;
  } finally {
    if (videoDir) {
      await rm(videoDir, { recursive: true, force: true });
    }
  }
}

/** What an attempt knows of the ones before it, and how it keeps its verdicts. */
interface Attempts {
  /** Whether the test has its verdict already (from before a block). */
  judged: (testId: UxTestId) => boolean;
  /** Keeps a verdict, unless the store refused the audit while it was being made. */
  keep: (result: UxTestResult) => void;
  /** The cookies of the attempt before, when it couldn't empty its cart: none otherwise. */
  visitor: readonly SessionCookie[];
  /** Hands this attempt's cookies to the next one (none when it left nothing behind). */
  leave: (cookies: SessionCookie[]) => void;
}

/**
 * Runs a journey's session and, when the store refused the audit meanwhile, a fresh one once it may
 * be contacted again (P9-08). Verdicts made before the block stand; only the rest is judged anew,
 * so every attempt gets further. When the store keeps refusing, what's left is reported as blocked
 * without sending it anything more: also for journeys that haven't started.
 */
async function pastBlocks(
  ctx: Ctx,
  viewport: ViewportSpec,
  tests: readonly { testId: UxTestId; name: string }[],
  attempt: (attempts: Attempts) => Promise<UxTestResult[]>,
): Promise<UxTestResult[]> {
  const { gate } = ctx.options;
  if (!gate) {
    return attempt({
      judged: () => false,
      keep: () => undefined,
      visitor: [],
      leave: () => undefined,
    });
  }
  const host = storeHost(ctx);
  const kept = new Map<UxTestId, UxTestResult>();
  let visitor: SessionCookie[] = [];
  while (await gate.open(host, ctx.options.wait)) {
    const before = gate.blocks(host);
    const results = await attempt({
      judged: (testId) => kept.has(testId),
      keep: (result) => {
        if (gate.blocks(host) === before && !kept.has(result.testId)) {
          kept.set(result.testId, result);
        }
      },
      visitor,
      leave: (cookies) => {
        visitor = cookies;
      },
    });
    if (gate.blocks(host) === before || tests.every(({ testId }) => kept.has(testId))) {
      return results.map((result) => kept.get(result.testId) ?? result);
    }
  }
  const outcome = unfinished(closedError(gate.closed(host)), null);
  return tests.map(
    ({ testId, name }) =>
      kept.get(testId) ?? {
        testId,
        name,
        viewport: viewport.name,
        durationMs: 0,
        screenshot: null,
        ...outcome,
      },
  );
}

/** The store's host, as the gate knows it. */
const storeHost = (ctx: Ctx) => new URL(ctx.plan.origin).hostname;

/** To wait for before anything that changes the cart: stores watch those closely (D-054). */
export async function beforeCartWrite(ctx: Ctx): Promise<void> {
  const started = performance.now();
  await ctx.options.gate?.write(storeHost(ctx));
  ctx.waited.ms += performance.now() - started;
}

/** One test in its own session; the screenshot shows where it ended. */
export async function inSession(
  ctx: Ctx,
  viewport: ViewportSpec,
  testId: UxTestId,
  name: string,
  body: (session: PageSession) => Promise<Outcome>,
): Promise<UxTestResult> {
  const attempt = (attempts: Attempts) =>
    withSession(ctx, viewport, attempts, async (session) => {
      const started = performance.now();
      let outcome: Outcome;
      try {
        outcome = await withDeadline(ctx, body(session), session, progressNow(ctx));
      } catch (error) {
        outcome = unfinished(error, session.page.url() || null);
      }
      const result: UxTestResult = {
        testId,
        name,
        viewport: viewport.name,
        durationMs: Math.round(performance.now() - started),
        screenshot: await screenshotOf(session.page),
        ...outcome,
        details: outcome.details.slice(0, DETAILS),
      };
      attempts.keep(result);
      return [result];
    });
  const [result] = await pastBlocks(ctx, viewport, [{ testId, name }], attempt);
  if (!result) {
    throw new Error(`The journey ${testId} returned no result`);
  }
  return result;
}

/** Records one step's outcome (with a screenshot of the page as it is now). */
export type RecordStep = (testId: UxTestId, outcome: Outcome) => Promise<void>;

/**
 * Several tests in one session, for a journey whose steps build on each other (the cart: one item
 * added once, then changed step by step). Each step is recorded with its own screenshot and time;
 * steps the session never reached are reported as unfinished (or not run). After a block the body
 * runs again: `judged` tells which steps have their verdict and needn't be repeated.
 */
export function inSessionSteps(
  ctx: Ctx,
  viewport: ViewportSpec,
  steps: readonly { testId: UxTestId; name: string }[],
  body: (
    session: PageSession,
    record: RecordStep,
    judged: (testId: UxTestId) => boolean,
  ) => Promise<void>,
): Promise<UxTestResult[]> {
  const attempt = (attempts: Attempts) =>
    withSession(ctx, viewport, attempts, async (session) => {
      const { judged, keep } = attempts;
      const recorded = new Map<UxTestId, UxTestResult>();
      const progress = progressNow(ctx);
      let last = performance.now();
      const record: RecordStep = async (testId, outcome) => {
        const step = steps.find((candidate) => candidate.testId === testId);
        if (!step || recorded.has(testId)) {
          return;
        }
        const screenshot = await screenshotOf(session.page);
        const now = performance.now();
        const result: UxTestResult = {
          testId,
          name: step.name,
          viewport: viewport.name,
          durationMs: Math.round(now - last),
          screenshot,
          ...outcome,
          details: outcome.details.slice(0, DETAILS),
        };
        recorded.set(testId, result);
        keep(result);
        Object.assign(progress, progressNow(ctx));
        last = now;
      };
      let stopped: Outcome | null = null;
      try {
        await withDeadline(ctx, body(session, record, judged), session, progress);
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
  return pastBlocks(ctx, viewport, steps, attempt);
}

/**
 * Leaves nothing behind on the store: a context that got a cart empties it, from a page of the
 * store (like the theme would), whatever page the journey ended on, or in a new one when its
 * deadline closed the page. Throws when the store didn't let it: the cart may still hold items.
 * `beforeWrite` paces the one change it may send (`beforeCartWrite`).
 */
export async function clearCart(
  session: PageSession,
  origin: string,
  beforeWrite: () => Promise<void> = async () => undefined,
): Promise<void> {
  const cookies = await session.context.cookies(origin);
  if (!cookies.some((cookie) => cookie.name === 'cart')) {
    return;
  }
  const page = session.page.isClosed() ? await session.context.newPage() : session.page;
  if (new URL(page.url()).origin !== origin) {
    await page.goto(`${origin}/cart.js`, { waitUntil: 'commit' });
  }
  const count = await page.evaluate(async (timeoutMs) => {
    const cart: unknown = await (
      await fetch('/cart.js', { signal: AbortSignal.timeout(timeoutMs) })
    ).json();
    return typeof cart === 'object' && cart !== null && 'item_count' in cart
      ? cart.item_count
      : null;
  }, PAGE_FETCH_MS);
  // A cart the journey emptied itself needs no further change.
  if (count === 0) {
    return;
  }
  await beforeWrite();
  await page.evaluate(async (timeoutMs) => {
    const response = await fetch('/cart/clear.js', {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`The store answered ${response.status}`);
    }
  }, PAGE_FETCH_MS);
}

/** A connection that stalled or broke: worth one more try, unlike an answer we don't like. */
const isNetworkHiccup = (error: unknown) =>
  error instanceof Error &&
  (error.name === 'TimeoutError' ||
    /net::ERR_(?:HTTP2_|QUIC_|CONNECTION_|NETWORK_|TIMED_OUT|EMPTY_RESPONSE)/.test(error.message));

/**
 * Loads a page like a shopper, who reloads once when it hangs; throws `StoreBlockedError` when the
 * store blocks it.
 */
export async function open(ctx: Ctx, page: Page, url: string): Promise<void> {
  const load = () => gotoUnblocked(page, url, ctx.options.gate);
  await load().catch((error: unknown) => {
    if (!isNetworkHiccup(error)) {
      throw error;
    }
    return load();
  });
  await dismissOverlays(page);
  await waitForQuietNetwork(page, 300, 3_000);
  await waitForFirstScreen(page);
}
