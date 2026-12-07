import type { Page, Response } from 'playwright-core';
import type { HostGate } from './host-gate.js';

/**
 * Pages a store's rate limiting or bot protection shows instead of the real page. Judging them
 * would report the challenge page's layout and "broken" journeys as the store's own defects, so
 * browser checks stop and say they were blocked.
 */

/** Cloudflare challenge pages (what Shopify storefronts show to suspected bots). */
const CHALLENGE_MARKERS =
  /challenges\.cloudflare\.com|\bcf-chl-|id="challenge-form"|Your connection needs to be verified/i;
const CHALLENGE_TITLES = /^(Just a moment\.\.\.|Attention Required!|Too Many Requests)$/i;

/** Shopify's storefront password form; its field is `type="password"`, `name="password"`. */
export const PASSWORD_FIELD =
  'form[action$="/password"] input[type="password"], form[action$="/password"] input[name="password"]';

/** A storefront password page (Shopify's `/password`, or its form on any URL). */
export async function isPasswordPage(page: Page): Promise<boolean> {
  if (new URL(page.url()).pathname.replace(/\/$/, '') === '/password') {
    return true;
  }
  const fields = await page
    .locator(PASSWORD_FIELD)
    .count()
    .catch(() => 0);
  return fields > 0;
}

/** The reason given when the store's password page answered instead of the page. */
const PASSWORD_PAGE = 'the storefront password page was shown';

export interface BlockedCheckOptions {
  /** The password page is what we came for (the unlock), not a block. */
  passwordPageOk?: boolean;
}

/** Why the loaded page isn't the store's page, or null when it is. */
export async function blockedReason(
  page: Page,
  status: number | null,
  options: BlockedCheckOptions = {},
): Promise<string | null> {
  if (status === 429) {
    return 'rate limited, HTTP 429';
  }
  if (!options.passwordPageOk && (await isPasswordPage(page))) {
    return PASSWORD_PAGE;
  }
  const [title, html] = await Promise.all([
    page.title().catch(() => ''),
    page.content().catch(() => ''),
  ]);
  if (CHALLENGE_TITLES.test(title.trim()) || CHALLENGE_MARKERS.test(html.slice(0, 200_000))) {
    return status && status >= 400
      ? `bot protection challenge, HTTP ${status}`
      : 'bot protection challenge';
  }
  return null;
}

export class StoreBlockedError extends Error {
  constructor(
    readonly reason: string,
    message = `The store’s rate limiting or bot protection blocked the page (${reason})`,
  ) {
    super(message);
    this.name = 'StoreBlockedError';
  }
}

/** The password page answered: the store is locked to us (no unlock, or it didn't hold). */
export class StorefrontLockedError extends StoreBlockedError {
  constructor() {
    super(PASSWORD_PAGE, 'The storefront password page was shown instead of the page');
    this.name = 'StorefrontLockedError';
  }
}

const blockedError = (reason: string) =>
  reason === PASSWORD_PAGE ? new StorefrontLockedError() : new StoreBlockedError(reason);

/** The most we wait for a store to let us back in before giving up on a page. */
const MAX_WAIT_MS = 60_000;

/**
 * Loads a page; when the store blocks it, waits out the pause the store asked for (shared by every
 * session through the gate) and tries once more. Throws `StoreBlockedError` if it's still blocked.
 */
export async function gotoUnblocked(
  page: Page,
  url: string,
  gate: HostGate | undefined,
  options: BlockedCheckOptions = {},
): Promise<Response | null> {
  const host = new URL(url).hostname;
  // Wait out a pause the store asked for before navigating, so it doesn't eat the load timeout.
  const pause = gate?.pausedFor(host) ?? 0;
  if (pause > MAX_WAIT_MS) {
    throw new StoreBlockedError(`asked to wait ${Math.round(pause / 1000)} s`);
  }
  if (pause > 0) {
    await page.waitForTimeout(pause);
  }
  // A load that times out while the store throttles us was held back by it (its files wait for
  // the pause), not slow on its own.
  const load = () =>
    page.goto(url, { waitUntil: 'load' }).catch((error: unknown) => {
      if (
        gate?.throttledRecently(host) &&
        error instanceof Error &&
        error.name === 'TimeoutError'
      ) {
        throw new StoreBlockedError('rate limited; the page didn’t finish loading');
      }
      throw error;
    });
  let response = await load();
  let reason = await blockedReason(page, response?.status() ?? null, options);
  if (reason === null) {
    return response;
  }
  if (reason === PASSWORD_PAGE) {
    // Waiting doesn't open a locked store.
    throw new StorefrontLockedError();
  }
  await page.waitForTimeout(Math.min(MAX_WAIT_MS, (gate?.pausedFor(host) ?? 0) + 2_000));
  response = await load();
  reason = await blockedReason(page, response?.status() ?? null, options);
  if (reason !== null) {
    throw blockedError(reason);
  }
  return response;
}
