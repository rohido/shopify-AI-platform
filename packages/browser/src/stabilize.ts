import type { Locator, Page } from 'playwright-core';

const FREEZE_CSS = `*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;
animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important;
caret-color:transparent!important;scroll-behavior:auto!important}`;

/** Waits until no request has been in flight for `quietMs` (bounded by `maxMs`). */
export async function waitForQuietNetwork(page: Page, quietMs = 500, maxMs = 5_000): Promise<void> {
  let inflight = 0;
  let lastActivity = Date.now();
  const started = (): void => {
    inflight += 1;
    lastActivity = Date.now();
  };
  const finished = (): void => {
    inflight = Math.max(0, inflight - 1);
    lastActivity = Date.now();
  };
  page.on('request', started);
  page.on('requestfinished', finished);
  page.on('requestfailed', finished);
  const deadline = Date.now() + maxMs;
  try {
    while (Date.now() < deadline) {
      if (inflight === 0 && Date.now() - lastActivity >= quietMs) {
        return;
      }
      await page.waitForTimeout(100);
    }
  } finally {
    page.off('request', started);
    page.off('requestfinished', finished);
    page.off('requestfailed', finished);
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

export function dynamicRegions(page: Page, extraSelectors: readonly string[] = []): Locator[] {
  return [...DYNAMIC_SELECTORS, ...extraSelectors].map((selector) => page.locator(selector));
}
