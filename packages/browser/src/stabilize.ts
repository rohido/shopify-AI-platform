import type { BrowserContext, Page, Request } from 'playwright-core';
import { inPage } from './page-tools.js';

const FREEZE_CSS = `*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;
animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important;
caret-color:transparent!important;scroll-behavior:auto!important}`;

/**
 * How long a request made from the page (`/cart.js`, product JSON, link checks) may take. Without
 * a limit one stuck request would hold its journey, and the whole UX job, forever.
 */
export const PAGE_FETCH_MS = 15_000;

interface Traffic {
  inFlight: Set<Request>;
  lastActivity: number;
}

const traffic = new WeakMap<Page, Traffic>();

/**
 * Starts following a page's requests, so a later wait also sees those already under way (an
 * add-to-cart call the click started can take seconds on a real store). Sessions call it as soon
 * as the page exists.
 */
export function trackRequests(page: Page): Traffic {
  const known = traffic.get(page);
  if (known) {
    return known;
  }
  const state: Traffic = { inFlight: new Set(), lastActivity: Date.now() };
  const done = (request: Request): void => {
    state.inFlight.delete(request);
    state.lastActivity = Date.now();
  };
  page.on('request', (request) => {
    state.inFlight.add(request);
    state.lastActivity = Date.now();
  });
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  traffic.set(page, state);
  return state;
}

/** Waits until no request has been in flight for `quietMs` (bounded by `maxMs`). */
export async function waitForQuietNetwork(page: Page, quietMs = 500, maxMs = 5_000): Promise<void> {
  const state = trackRequests(page);
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (state.inFlight.size === 0 && Date.now() - state.lastActivity >= quietMs) {
      return;
    }
    await page.waitForTimeout(100);
  }
}

export interface IntroPatience {
  /** A loading screen or an intro gets this long to go away; a page that keeps it is judged as it is. */
  longestMs: number;
  /** A first screen that has stood still this long isn't loading: that's all there is. */
  stillMs: number;
}
const INTRO_PATIENCE: IntroPatience = { longestMs: 12_000, stillMs: 4_000 };
/** What comes after an intro usually moves into place (ms). */
const ENTRANCE_MS = 1_000;
/** Visits whose site turned out to have nothing to use on a first screen: no need to wait again. */
const nothingToCome = new WeakSet<BrowserContext>();

/**
 * Waits until the first screen offers something to use. Some sites open with a loading screen or an
 * intro laid over the page: links and buttons are there, but covered, and a screenshot or a check
 * taken now would be about the intro. Ordinary pages pass at once.
 */
export async function waitForFirstScreen(
  page: Page,
  patience: IntroPatience = INTRO_PATIENCE,
): Promise<void> {
  if (nothingToCome.has(page.context())) {
    return;
  }
  const outcome = await page
    .evaluate(async ({ longestMs, stillMs }): Promise<'READY' | 'CAME' | 'NOTHING'> => {
      const CONTROLS =
        'a[href], button, input, select, textarea, summary, [role="button"], [role="link"]';
      /** A chat button floats above any intro: it takes two to say the page is there. */
      const canBeUsed = () => {
        let usable = 0;
        for (const control of document.querySelectorAll(CONTROLS)) {
          const box = control.getBoundingClientRect();
          const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
          if (
            box.width < 2 ||
            box.height < 2 ||
            x < 0 ||
            x > innerWidth ||
            y < 0 ||
            y > innerHeight
          ) {
            continue;
          }
          const hit = document.elementFromPoint(x, y);
          if (hit && (control.contains(hit) || hit.contains(control))) {
            usable += 1;
          }
          if (usable > 1) {
            return true;
          }
        }
        return false;
      };
      if (canBeUsed()) {
        return 'READY';
      }
      const started = performance.now();
      let moved = started;
      const watch = new MutationObserver(() => {
        moved = performance.now();
      });
      watch.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      let came = false;
      while (
        !came &&
        performance.now() - started < longestMs &&
        performance.now() - moved < stillMs
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        came = canBeUsed();
      }
      watch.disconnect();
      return came ? 'CAME' : 'NOTHING';
    }, patience)
    // The page went elsewhere meanwhile: whoever opened it finds out.
    .catch(() => 'READY' as const);
  if (outcome === 'NOTHING') {
    nothingToCome.add(page.context());
  } else if (outcome === 'CAME') {
    await page.waitForTimeout(ENTRANCE_MS);
    await waitForQuietNetwork(page);
  }
}

/**
 * Gives a page its full height that keeps it in an element as tall as the window and scrolls that: a
 * screenshot, and whatever is measured, would end with the first screen. The element and everything
 * around it grow with what is in them, like a page on any other site.
 */
async function unroll(page: Page): Promise<void> {
  await inPage(
    page,
    ({ scroller, style }) => {
      const inner = scroller();
      if (inner === (document.scrollingElement ?? document.documentElement)) {
        return;
      }
      for (let el: Element | null = inner; el; el = el.parentElement) {
        const { overflowX, position } = style(el);
        const set = (name: string, value: string) =>
          (el as HTMLElement).style.setProperty(name, value, 'important');
        set('height', 'auto');
        set('max-height', 'none');
        set('overflow-x', ['hidden', 'clip'].includes(overflowX) ? 'clip' : 'visible');
        set('overflow-y', 'visible');
        if (position === 'fixed' || position === 'absolute') {
          set('position', 'relative');
          set('inset', 'auto');
        }
      }
    },
    null,
  ).catch(() => undefined);
}

export interface StabilizeOptions {
  maxScrollPx?: number;
  /** Lay a page out in full that scrolls inside an element (`unroll`): to look at it, not to use it. */
  unrolled?: boolean;
}

/**
 * Makes a page deterministic before it is measured: no animations or transitions, web fonts
 * loaded, past its loading screen, lazy content triggered by scrolling to the bottom, network
 * settled, back at the top.
 */
export async function stabilize(
  page: Page,
  { maxScrollPx = 15_000, unrolled = false }: StabilizeOptions = {},
): Promise<void> {
  await page.addStyleTag({ content: FREEZE_CSS }).catch(() => undefined);
  await page
    .evaluate(() =>
      Promise.race([
        document.fonts.ready.then(() => undefined),
        new Promise((r) => setTimeout(r, 3_000)),
      ]),
    )
    .catch(() => undefined);
  await waitForFirstScreen(page);
  if (unrolled) {
    await unroll(page);
  }
  await inPage(
    page,
    async ({ scroller }, { limit }) => {
      const target = scroller();
      const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
      const go = async (y: number, ms: number) => {
        target.scrollTo(0, y);
        await new Promise((resolve) => setTimeout(resolve, ms));
      };
      let y = 0;
      for (; y < Math.min(target.scrollHeight, limit); y += step) {
        await go(y, 60);
      }
      // Back up like a shopper, too: a bar that shows while something is out of sight misses a jump over it.
      for (; y > 0; y -= step) {
        await go(y, 30);
      }
      target.scrollTo(0, 0);
    },
    { limit: maxScrollPx },
  ).catch(() => undefined);
  await waitForQuietNetwork(page);
}

/** How long a page gets to come to rest (ms); what never does is held where it is. */
const REST_MS = 4_000;

/**
 * Holds a page still for what follows. Sliders and running lines go on by themselves: a picture taken
 * after measuring would show something else than what was measured, or a slider halfway between two
 * slides. Waits for a moment of rest, then ends the page's timers; its scripts start nothing new.
 */
export async function holdStill(page: Page, restMs = REST_MS): Promise<void> {
  await page
    .evaluate(async (limit) => {
      const places = () =>
        [...document.querySelectorAll('h1, h2, h3, p, a, img, video')]
          .slice(0, 500)
          .map((el) => {
            const { left, top } = el.getBoundingClientRect();
            return `${Math.round(left)} ${Math.round(top)} ${getComputedStyle(el).opacity}`;
          })
          .join();
      const started = performance.now();
      let before = '';
      for (let calm = 0; calm < 2 && performance.now() - started < limit; ) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const now = places();
        calm = now === before ? calm + 1 : 0;
        before = now;
      }
      const nothing = () => 0;
      // Timeouts and intervals are numbered together.
      for (let id = window.setTimeout(nothing); id > 0; id -= 1) {
        window.clearTimeout(id);
      }
      for (let id = window.requestAnimationFrame(nothing); id > 0; id -= 1) {
        window.cancelAnimationFrame(id);
      }
      Object.assign(window, {
        setTimeout: nothing,
        setInterval: nothing,
        requestAnimationFrame: nothing,
        requestIdleCallback: nothing,
      });
    }, restMs)
    .catch(() => undefined);
}

/** Cookie banners and newsletter popups seen on Shopify stores; projects can add their own. */
const DISMISS_SELECTORS = [
  '#shopify-pc__banner__btn-accept',
  '#onetrust-accept-btn-handler',
  '.cc-btn.cc-dismiss',
  '.cc-btn.cc-allow',
  'button.klaviyo-close-form',
  '[aria-label="Close dialog"]',
  '[data-cookie-accept]',
];
const DISMISS_TEXT =
  /^(accept( all)?( cookies)?|allow( all)?|agree|i agree|ok|okay|got it|close|no,? thanks|dismiss|×|✕)$/i;

/**
 * Closes cookie banners and popups so they don't cover what is measured: known selectors first,
 * then buttons with dismiss wording inside dialogs or fixed overlays, then Escape.
 */
export async function dismissOverlays(
  page: Page,
  extraSelectors: readonly string[] = [],
): Promise<number> {
  let dismissed = 0;
  for (const selector of [...extraSelectors, ...DISMISS_SELECTORS]) {
    const target = page.locator(selector).first();
    if (await target.isVisible().catch(() => false)) {
      await target
        .click({ timeout: 1_000 })
        .then(() => (dismissed += 1))
        .catch(() => undefined);
    }
  }
  const candidates = page.locator(
    '[role="dialog"] button, [aria-modal="true"] button, [class*="popup" i] button, [class*="modal" i] button, [class*="cookie" i] button',
  );
  const count = Math.min(await candidates.count().catch(() => 0), 20);
  for (let i = 0; i < count; i += 1) {
    const button = candidates.nth(i);
    const label = (
      (await button.getAttribute('aria-label').catch(() => null)) ??
      (await button.textContent().catch(() => null)) ??
      ''
    ).trim();
    if (DISMISS_TEXT.test(label) && (await button.isVisible().catch(() => false))) {
      await button
        .click({ timeout: 1_000 })
        .then(() => (dismissed += 1))
        .catch(() => undefined);
    }
  }
  await page.keyboard.press('Escape').catch(() => undefined);
  return dismissed;
}

/** Products a store suggests: others on every visit (`product-recommendations` is Shopify's own element). */
export const SUGGESTED_SELECTORS = [
  'product-recommendations',
  '[class*="recommendation" i]',
  '[class*="recently-viewed" i]',
  '[class*="recently_viewed" i]',
];

/**
 * Regions whose pixels change between runs by design: carousels, timers, embeds, video, and the products a
 * store suggests.
 */
export const DYNAMIC_SELECTORS = [
  'iframe',
  'video',
  ...SUGGESTED_SELECTORS,
  '[class*="carousel" i]',
  '[class*="slideshow" i]',
  '[class*="slider" i]',
  '[class*="marquee" i]',
  '[class*="countdown" i]',
  '[class*="timer" i]',
];
