import type { Locator, Page, Request } from 'playwright-core';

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

/**
 * Makes a page deterministic before it is measured: no animations or transitions, web fonts
 * loaded, lazy content triggered by scrolling to the bottom, network settled, back at the top.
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
