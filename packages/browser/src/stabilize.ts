import type { BrowserContext, Locator, Page, Request } from 'playwright-core';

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
 * Makes a page deterministic before it is measured: no animations or transitions, web fonts
 * loaded, past its loading screen, lazy content triggered by scrolling to the bottom, network
 * settled, back at the top.
 */
export async function stabilize(page: Page, maxScrollPx = 15_000): Promise<void> {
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
  await page
    .evaluate(async (limit) => {
      const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
      for (let y = 0; y < Math.min(document.documentElement.scrollHeight, limit); y += step) {
        window.scrollTo(0, y);
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      window.scrollTo(0, 0);
    }, maxScrollPx)
    .catch(() => undefined);
  await waitForQuietNetwork(page);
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

/** Regions whose pixels change between runs by design (carousels, timers, embeds, video). */
const DYNAMIC_SELECTORS = [
  'iframe',
  'video',
  '[class*="carousel" i]',
  '[class*="slideshow" i]',
  '[class*="slider" i]',
  '[class*="marquee" i]',
  '[class*="countdown" i]',
  '[class*="timer" i]',
];

/** What masked regions are painted with in screenshots. */
export const MASK_COLOR = '#FF00FF';

/** Whether an RGBA pixel is of `MASK_COLOR`, give or take what scaling and compression do to it. */
export const isMask = (pixels: Buffer, at: number): boolean =>
  (pixels[at] ?? 0) > 235 && (pixels[at + 1] ?? 0) < 40 && (pixels[at + 2] ?? 0) > 235;

export function dynamicRegions(page: Page, extraSelectors: readonly string[] = []): Locator[] {
  return [...DYNAMIC_SELECTORS, ...extraSelectors].map((selector) => page.locator(selector));
}
