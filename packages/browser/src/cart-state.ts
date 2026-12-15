import type { Page, Request } from 'playwright-core';
import { StoreBlockedError } from './blocked.js';
import { currencyDecimals } from './money.js';
import { PAGE_FETCH_MS, waitForQuietNetwork } from './stabilize.js';

/** The cart as the platform reports it (`/cart.js`), shared by the cart journeys. */

export const CART_LINES =
  '[name^="updates"], .cart-item, [data-cart-item], cart-items tr, .cart__item';

/** The item the add-to-cart test managed to add; later journeys add it again to their own carts. */
export interface AddedItem {
  url: string;
  path: string;
  variantId: number;
}

export interface CartLine {
  variantId: number;
  quantity: number;
  /** Line price after line discounts, in minor units. */
  linePrice: number;
  title: string;
}

/** `/cart.js`, the platform's account of the cart (amounts in minor units, visitor's currency). */
export interface CartState {
  itemCount: number;
  total: number;
  subtotal: number;
  currency: string | null;
  lines: CartLine[];
  codes: { code: string; applicable: boolean }[];
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const numberOf = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
export const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

export function parseCart(value: unknown): CartState {
  const cart = isRecord(value) ? value : {};
  const items = Array.isArray(cart.items) ? cart.items.filter(isRecord) : [];
  const codes = Array.isArray(cart.discount_codes) ? cart.discount_codes.filter(isRecord) : [];
  return {
    itemCount: numberOf(cart.item_count),
    total: numberOf(cart.total_price),
    subtotal: numberOf(cart.items_subtotal_price ?? cart.total_price),
    currency: textOf(cart.currency) || null,
    lines: items.map((item) => ({
      variantId: numberOf(item.variant_id ?? item.id),
      quantity: numberOf(item.quantity),
      linePrice: numberOf(item.final_line_price ?? item.line_price),
      title: textOf(item.product_title) || textOf(item.title),
    })),
    codes: codes.map((code) => ({
      code: textOf(code.code),
      applicable: code.applicable === true,
    })),
  };
}

export async function readCart(page: Page): Promise<CartState> {
  const read = (): Promise<{ status: number; data: unknown }> =>
    page.evaluate(async (timeoutMs) => {
      const response = await fetch('/cart.js', { signal: AbortSignal.timeout(timeoutMs) });
      const text = await response.text();
      try {
        return { status: response.status, data: JSON.parse(text) as unknown };
      } catch {
        return { status: response.status, data: null };
      }
    }, PAGE_FETCH_MS);
  // A store busy with the cart (a change still running, throttling) can hold one read past the
  // limit; the next one usually gets through.
  const { status, data } = await read().catch((error: unknown) => {
    if (error instanceof Error && /TimeoutError|timed out/.test(error.message)) {
      return read();
    }
    throw error;
  });
  // A throttled store answers with its 429 page instead of the cart: blocked, not a defect.
  if (status === 429 || data === null) {
    throw new StoreBlockedError(
      status === 429 ? 'rate limited, HTTP 429' : `the cart answered HTTP ${status} without data`,
    );
  }
  return parseCart(data);
}

export const quantityOf = (cart: CartState, variantId: number): number =>
  cart.lines.find((line) => line.variantId === variantId)?.quantity ?? 0;

export const formatMoney = (cents: number, cart: CartState): string =>
  `${(cents / 100).toFixed(currencyDecimals(cart.currency))}${cart.currency ? ` ${cart.currency}` : ''}`;

/** Puts one unit of the variant in this session's cart, as a theme's script would. */
export async function addFromPage(page: Page, variantId: number): Promise<void> {
  await page.evaluate(
    async ({ id, timeoutMs }) => {
      await fetch('/cart/add.js', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, quantity: 1 }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    },
    { id: variantId, timeoutMs: PAGE_FETCH_MS },
  );
}

/** How long a cart change may take to show in the platform's cart. */
const SETTLE_MS = 5_000;

/**
 * Waits (bounded) until the platform's cart shows the change an action started: themes send
 * add-to-cart and quantity requests late or debounce them, and then re-render the cart.
 */
export async function cartSettles(page: Page, done: (cart: CartState) => boolean): Promise<void> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    await waitForQuietNetwork(page, 400, 10_000);
    if (done(await readCart(page)) || Date.now() > deadline) {
      break;
    }
    await page.waitForTimeout(500);
  }
  // The theme re-renders the cart once the change is in.
  await waitForQuietNetwork(page, 400, 5_000);
}

/** Where pages send changes to the cart: the Ajax endpoints, and the cart form itself. */
const CART_WRITE = /\/cart(?:\/(?:add|change|update|clear)(?:\.js)?)?\/?$/;
/** A page drops its own requests when it moves on, and the guard refuses some on purpose. */
const DROPPED_ON_PURPOSE = /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/;

const isCartWrite = (request: Request): boolean =>
  request.method() === 'POST' && CART_WRITE.test(new URL(request.url()).pathname);

/**
 * Follows the cart changes a page sends. A change the store never answered (or answered with a
 * server error) says nothing about the theme that sent it: once that happened, what the cart shows
 * afterwards can't be held against the store. Returns why, or null while every change was answered.
 */
export function watchCartWrites(page: Page): { unanswered: () => string | null } {
  const waiting = new Set<Request>();
  let lost: string | null = null;
  page.on('request', (request) => {
    if (isCartWrite(request)) {
      waiting.add(request);
    }
  });
  page.on('response', (response) => {
    if (waiting.delete(response.request()) && response.status() >= 500) {
      lost ??= `The store answered a change to the cart with HTTP ${response.status()}`;
    }
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'unknown reason';
    if (waiting.delete(request) && !DROPPED_ON_PURPOSE.test(reason)) {
      lost ??= `A change to the cart didn’t reach the store (${reason})`;
    }
  });
  return {
    unanswered: () => {
      if (waiting.size > 0) {
        lost ??= 'The store didn’t answer a change to the cart in time';
      }
      return lost;
    },
  };
}
