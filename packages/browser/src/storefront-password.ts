import type { Browser } from 'playwright-core';
import type { AssetCache } from './asset-cache.js';
import {
  blockedReason,
  gotoUnblocked,
  isPasswordPage,
  PASSWORD_FIELD,
  StoreBlockedError,
} from './blocked.js';
import type { HostGate } from './host-gate.js';
import { openSession, type ViewportSpec } from './session.js';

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
}

export type BrowserUnlockResult =
  | { status: 'OK'; cookies: StorefrontCookie[] }
  | { status: 'NOT_PROTECTED' | 'INVALID_PASSWORD' };

const VIEWPORT: ViewportSpec = { name: 'unlock', width: 1280, height: 800 };
const UNLOCK_TIMEOUT_MS = 30_000;

/**
 * Gets past a storefront password the way a shopper does (D-046): Chromium opens the store, sends
 * the password form and keeps the cookies the store sets — over the same network path and with
 * the same browser as the checks that use them, so the store sees one consistent visitor. Throws
 * `StoreBlockedError` when the store's rate limiting or bot protection answers instead.
 */
export async function unlockStorefrontInBrowser(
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
  });
  try {
    const { page } = session;
    page.setDefaultTimeout(UNLOCK_TIMEOUT_MS);
    await gotoUnblocked(page, `${options.origin}/`, options.gate, { passwordPageOk: true });
    const field = page.locator(PASSWORD_FIELD).first();
    if ((await field.count()) === 0) {
      if (await isPasswordPage(page)) {
        throw new Error('The storefront password form was not found on the password page');
      }
      return { status: 'NOT_PROTECTED' };
    }
    let status: number | null = null;
    page.on('response', (response) => {
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
        status = response.status();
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
    const reason = await blockedReason(page, status, { passwordPageOk: true });
    if (reason !== null) {
      throw new StoreBlockedError(reason);
    }
    if (await isPasswordPage(page)) {
      return { status: 'INVALID_PASSWORD' };
    }
    const cookies = await session.context.cookies(options.origin);
    return {
      status: 'OK',
      cookies: cookies.map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        url: options.origin,
      })),
    };
  } finally {
    await session.close().catch(() => undefined);
  }
}
