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

/** Why the loaded page isn't the store's page, or null when it is. */
export async function blockedReason(page: Page, status: number | null): Promise<string | null> {
  if (status === 429) {
    return 'rate limited, HTTP 429';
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
  constructor(readonly reason: string) {
    super(`The store’s rate limiting or bot protection blocked the page (${reason})`);
    this.name = 'StoreBlockedError';
  }
}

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
  let reason = await blockedReason(page, response?.status() ?? null);
  if (reason === null) {
    return response;
  }
  await page.waitForTimeout(Math.min(MAX_WAIT_MS, (gate?.pausedFor(host) ?? 0) + 2_000));
  response = await load();
  reason = await blockedReason(page, response?.status() ?? null);
  if (reason !== null) {
    throw new StoreBlockedError(reason);
  }
  return response;
}
