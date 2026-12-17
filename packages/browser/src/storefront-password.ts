import type { StoreHeaders } from '@qa/crawler';
import type { Browser, Response } from 'playwright-core';
import type { AssetCache } from './asset-cache.js';
import {
  blockedReason,
  closedError,
  gotoUnblocked,
  isPasswordPage,
  PASSWORD_FIELD,
  StoreBlockedError,
} from './blocked.js';
import type { HostGate, WaitOptions } from './host-gate.js';
import { openSession, type PageSession, type ViewportSpec } from './session.js';
import { within } from './within.js';

export interface StorefrontCookie {
  name: string;
  value: string;
  url: string;
}

export interface BrowserUnlockOptions {
  origin: string;
  password: string;
  proxyUrl: string;
  isAllowedHost: (host: string) => boolean;
  userAgent: string;
  gate?: HostGate;
  assetCache?: AssetCache;
  /** The store's own headers for its requests (see `SessionOptions.storeHeaders`). */
  storeHeaders?: StoreHeaders;
  /** Told when the unlock waits for the store to let the audit back in (P9-08). */
  wait?: WaitOptions;
}

export type BrowserUnlockResult =
  | { status: 'OK'; cookies: StorefrontCookie[] }
  | { status: 'NOT_PROTECTED' | 'INVALID_PASSWORD' };

const VIEWPORT: ViewportSpec = { name: 'unlock', width: 1280, height: 800 };
/** For each step, and for all of them: a page that never lets go answers no step at all. */
const UNLOCK_TIMEOUT_MS = 30_000;
const UNLOCK_MS = 2 * 60_000;

/**
 * Gets past a storefront password the way a shopper does (D-046): Chromium opens the store, sends
 * the password form and keeps the cookies the store sets — over the same network path and with
 * the same browser as the checks that use them, so the store sees one consistent visitor. When
 * the store's rate limiting or bot protection answers instead, it waits and tries again; a store
 * that keeps refusing ends in a `StoreBlockedError`.
 */
export async function unlockStorefrontInBrowser(
  browser: Browser,
  options: BrowserUnlockOptions,
): Promise<BrowserUnlockResult> {
  const { gate } = options;
  if (!gate) {
    return unlockOnce(browser, options);
  }
  const host = new URL(options.origin).hostname;
  while (await gate.open(host, options.wait)) {
    const before = gate.blocks(host);
    try {
      return await unlockOnce(browser, options);
    } catch (error) {
      if (gate.blocks(host) === before) {
        throw error;
      }
    }
  }
  throw closedError(gate.closed(host));
}

async function unlockOnce(
  browser: Browser,
  options: BrowserUnlockOptions,
): Promise<BrowserUnlockResult> {
  const session = await openSession(browser, {
    viewport: VIEWPORT,
    proxyUrl: options.proxyUrl,
    isAllowedHost: options.isAllowedHost,
    userAgent: options.userAgent,
    ...(options.gate ? { gate: options.gate } : {}),
    ...(options.assetCache ? { assetCache: options.assetCache } : {}),
    ...(options.storeHeaders ? { storeHeaders: options.storeHeaders } : {}),
  });
  try {
    return await within(
      UNLOCK_MS,
      sendPassword(session, options),
      'The storefront kept the browser busy instead of taking its password',
    );
  } finally {
    await session.close().catch(() => undefined);
  }
}

async function sendPassword(
  { page, context }: PageSession,
  options: BrowserUnlockOptions,
): Promise<BrowserUnlockResult> {
  page.setDefaultTimeout(UNLOCK_TIMEOUT_MS);
  await gotoUnblocked(page, `${options.origin}/`, options.gate, { passwordPageOk: true });
  const field = page.locator(PASSWORD_FIELD).first();
  if ((await field.count()) === 0) {
    if (await isPasswordPage(page)) {
      throw new Error('The storefront password form was not found on the password page');
    }
    return { status: 'NOT_PROTECTED' };
  }
  let answer: Response | null = null;
  page.on('response', (response) => {
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
      answer = response;
    }
  });
  const navigated = page.waitForEvent('framenavigated', {
    predicate: (frame) => frame === page.mainFrame(),
  });
  // Themes often keep the form in a closed dialog ("Enter using password"): fill and submit it
  // in the page instead of typing into a field that may be hidden.
  await field.evaluate((input, password) => {
    if (input instanceof HTMLInputElement && input.form) {
      input.value = password;
      input.form.requestSubmit();
    }
  }, options.password);
  await navigated;
  await page.waitForLoadState('load');
  const reason = await blockedReason(page, answer, { passwordPageOk: true });
  if (reason !== null) {
    throw new StoreBlockedError(reason);
  }
  if (await isPasswordPage(page)) {
    return { status: 'INVALID_PASSWORD' };
  }
  const cookies = await context.cookies(options.origin);
  return {
    status: 'OK',
    cookies: cookies.map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      url: options.origin,
    })),
  };
}
