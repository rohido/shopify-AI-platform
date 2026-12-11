import type { Page, Response } from 'playwright-core';
import { type BlockKind, type HostGate, retryAfterMs } from './host-gate.js';

/**
 * Pages a store's rate limiting or bot protection shows instead of the real page. Judging them
 * would report the challenge page's layout and "broken" journeys as the store's own defects, so
 * browser checks stop and say they were blocked. The check itself is never attempted (D-054): the
 * audit stops asking, waits, and tries the page again later.
 */

/** Cloudflare challenge pages (what Shopify storefronts show to suspected bots). */
const CHALLENGE_MARKERS =
  /challenges\.cloudflare\.com|\bcf-chl-|id="challenge-form"|Your connection needs to be verified/i;
const CHALLENGE_TITLES =
  /^(Just a moment\.\.\.|Attention Required!|Too Many Requests|Verifying your connection\.*)$/i;
/** Shopify app proxies answer under these paths: their limits are the app's, not the store's. */
const APP_PROXY = /^(?:\/[a-z]{2}(?:-[a-z]{2,4})?)?\/(?:apps|a|community|tools)\//i;

type Answer = Pick<Response, 'status' | 'headers'>;

/** How the store refused a request, from its answer alone; null when it didn't. */
export function refusalOf(url: URL, answer: Answer): BlockKind | null {
  if (/\bchallenge\b/i.test(answer.headers()['cf-mitigated'] ?? '')) {
    return 'CHALLENGE';
  }
  return answer.status() === 429 && !APP_PROXY.test(url.pathname) ? 'RATE_LIMIT' : null;
}

/** Closes the host for every session when the store refused this request. */
export function noteRefusal(gate: HostGate, url: URL, answer: Answer): void {
  const kind = refusalOf(url, answer);
  if (kind) {
    gate.block(url.hostname, kind, retryAfterMs(answer.headers()['retry-after']));
  }
}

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

const REASONS: Record<BlockKind, string> = {
  CHALLENGE: 'bot protection challenge',
  RATE_LIMIT: 'rate limited',
};

/** Why the loaded page isn't the store's page, or null when it is. */
export async function blockedReason(
  page: Page,
  answer: Answer | null,
  options: BlockedCheckOptions = {},
): Promise<string | null> {
  const status = answer?.status() ?? null;
  const refused = answer ? refusalOf(new URL(page.url()), answer) : null;
  if (refused) {
    return `${REASONS[refused]}, HTTP ${status}`;
  }
  if (!options.passwordPageOk && (await isPasswordPage(page))) {
    return PASSWORD_PAGE;
  }
  const [title, html] = await Promise.all([
    page.title().catch(() => ''),
    page.content().catch(() => ''),
  ]);
  if (CHALLENGE_TITLES.test(title.trim()) || CHALLENGE_MARKERS.test(html.slice(0, 200_000))) {
    return status && status >= 400 ? `${REASONS.CHALLENGE}, HTTP ${status}` : REASONS.CHALLENGE;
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

/** The host is closed (or refused us for good): what a check that can't run reports. */
export const closedError = (kind: BlockKind | null): StoreBlockedError =>
  new StoreBlockedError(kind ? REASONS[kind] : 'the store kept refusing');

/**
 * Loads a page. When the store refuses it, the host is closed for every session and a
 * `StoreBlockedError` ends the check at once; whoever runs the check waits and starts it again
 * (`HostGate.open`), so nothing is sent to a store that asked us to stop.
 */
export async function gotoUnblocked(
  page: Page,
  url: string,
  gate: HostGate | undefined,
  options: BlockedCheckOptions = {},
): Promise<Response | null> {
  const host = new URL(url).hostname;
  const stopIfClosed = () => {
    const kind = gate?.closed(host);
    if (kind) {
      throw closedError(kind);
    }
  };
  stopIfClosed();
  let response: Response | null;
  try {
    response = await page.goto(url, { waitUntil: 'load' });
  } catch (error) {
    // The guard refuses what a closed host would get, which ends the load with a network error.
    stopIfClosed();
    throw error;
  }
  const reason = await blockedReason(page, response, options);
  if (reason === null) {
    return response;
  }
  if (reason === PASSWORD_PAGE) {
    throw new StorefrontLockedError();
  }
  gate?.block(
    host,
    reason.startsWith(REASONS.RATE_LIMIT) ? 'RATE_LIMIT' : 'CHALLENGE',
    retryAfterMs(response?.headers()['retry-after']),
  );
  throw new StoreBlockedError(reason);
}
