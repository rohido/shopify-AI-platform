import type { Page } from 'playwright-core';
import { currencyDecimals } from './money.js';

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
  const raw: unknown = await page.evaluate(async () => (await fetch('/cart.js')).json());
  return parseCart(raw);
}

export const quantityOf = (cart: CartState, variantId: number): number =>
  cart.lines.find((line) => line.variantId === variantId)?.quantity ?? 0;

export const formatMoney = (cents: number, cart: CartState): string =>
  `${(cents / 100).toFixed(currencyDecimals(cart.currency))}${cart.currency ? ` ${cart.currency}` : ''}`;

/** Puts one unit of the variant in this session's cart, as a theme's script would. */
export async function addFromPage(page: Page, variantId: number): Promise<void> {
  await page.evaluate(async (id) => {
    await fetch('/cart/add.js', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, quantity: 1 }),
    });
  }, variantId);
}
