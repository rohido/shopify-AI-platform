import { randomBytes } from 'node:crypto';
import type { Locator, Page, Response } from 'playwright-core';
import {
  type AddedItem,
  addFromPage,
  CART_LINES,
  type CartState,
  cartSettles,
  formatMoney,
  isRecord,
  quantityOf,
  readCart,
  textOf,
} from './cart-state.js';
import { amountsIn, currencyDecimals, showsAmount } from './money.js';
import { waitForQuietNetwork } from './stabilize.js';
import {
  beforeCartWrite,
  type Ctx,
  type Outcome,
  open,
  type RecordStep,
  skipped,
} from './ux-session.js';
import type { UxTestId } from './ux-types.js';

/**
 * The cart page (P9-02), step by step within the cart visit (`cart.ts`): the line shows, survives
 * a revisit, follows quantity changes with the right total and free-shipping progress, explains an
 * invalid discount code and goes away when removed. Judged by `/cart.js` and the page together.
 */

const QUANTITY_INPUT =
  'input[name^="updates"], input[data-cart-quantity], input[data-quantity-variant-id]';
const PLUS =
  'button[name="plus"], button[aria-label*="increase" i], button[class*="plus" i], button[data-action*="increase" i]';
const MINUS =
  'button[name="minus"], button[aria-label*="decrease" i], button[class*="minus" i], button[data-action*="decrease" i]';
const REMOVE =
  '[aria-label^="remove" i], a[href*="/cart/change"][href*="quantity=0"], cart-remove-button a, cart-remove-button button, button[name="remove"], button[class*="remove" i], a[class*="remove" i]';
const TOTALS = '[class*="total" i], [id*="total" i], [data-cart-total]';
const DISCOUNT_INPUT =
  'input[name="discount"], input[name*="coupon" i], input[id*="discount" i], input[placeholder*="discount" i], input[placeholder*="coupon" i], input[placeholder*="promo" i], input[aria-label*="discount" i]';
/** Marks the cart line the journey works on (themes re-render lines, so it is set again each time). */
const LINE_MARK = 'data-qa-cart-line';
const APPLY_MARK = 'data-qa-apply';
/** How the platform or theme says a code didn't work. */
const INVALID_CODE =
  /invalid|not valid|isn[’']t valid|can[’']?t be (applied|used)|cannot be (applied|used)|couldn[’']t be (applied|used)|does(n[’']t| not) exist|not (found|recogni[sz]ed|applicable|eligible|available)|isn[’']t (available|eligible)|unavailable|unable to apply|enter a valid|expired/i;
/** How a store says the quantity is capped (stock, purchase limits). */
const QUANTITY_CAP = /only \d+|not enough|maximum|limit|no more|in stock|available/i;

/** What the cart page shows: the marked line's quantity field, the totals, free shipping. */
export interface ShownCart {
  quantity: number | null;
  totals: string[];
  freeShipping: string | null;
  lines: number;
  linksToProduct: number;
}

export interface CartView extends ShownCart {
  cart: CartState;
}

/** The cart as the platform holds it and as the page shows it; marks the line to act on. */
async function viewCart(page: Page, productPath: string): Promise<CartView> {
  const shown: ShownCart = await page.evaluate(
    ({ quantityInput, lineSelector, totalsSelector, mark, path }) => {
      const visible = (element: Element) =>
        element.checkVisibility ? element.checkVisibility() : element.getClientRects().length > 0;
      const clean = (element: Element) => (element.textContent ?? '').replace(/\s+/g, ' ').trim();
      for (const old of document.querySelectorAll(`[${mark}]`)) {
        old.removeAttribute(mark);
      }
      const input = [...document.querySelectorAll<HTMLInputElement>(quantityInput)].find(visible);
      const anchor = input ?? [...document.querySelectorAll(lineSelector)].find(visible) ?? null;
      const line = anchor
        ? (anchor.closest('tr') ??
          anchor.closest('li') ??
          anchor.closest('[data-cart-item], [class*="cart-item" i], [class*="line-item" i]') ??
          anchor.parentElement)
        : null;
      line?.setAttribute(mark, '');
      const root = document.querySelector('main') ?? document.body;
      const totalNodes = [...root.querySelectorAll(totalsSelector)].filter(
        (element) => visible(element) && !line?.contains(element),
      );
      const totals = totalNodes
        .filter(
          (element) => !totalNodes.some((other) => other !== element && element.contains(other)),
        )
        .map(clean)
        .filter((text) => /\d/.test(text))
        .slice(0, 12);
      // The smallest visible element mentioning free shipping, widened to the sentence around it.
      const mention = [...root.querySelectorAll('*')].find(
        (element) =>
          visible(element) &&
          /free shipping/i.test(element.textContent ?? '') &&
          ![...element.children].some((child) => /free shipping/i.test(child.textContent ?? '')),
      );
      let message: Element | null = mention ?? null;
      while (
        message?.parentElement &&
        message.parentElement !== root &&
        !/\d/.test(message.textContent ?? '') &&
        clean(message.parentElement).length < 200
      ) {
        message = message.parentElement;
      }
      return {
        quantity: input ? Number(input.value) : null,
        totals,
        freeShipping: message ? clean(message).slice(0, 300) : null,
        lines: [...document.querySelectorAll(lineSelector)].filter(visible).length,
        linksToProduct: [...root.querySelectorAll(`a[href*="${CSS.escape(path)}"]`)].length,
      };
    },
    {
      quantityInput: QUANTITY_INPUT,
      lineSelector: CART_LINES,
      totalsSelector: TOTALS,
      mark: LINE_MARK,
      path: productPath,
    },
  );
  return { cart: await readCart(page), ...shown };
}

/**
 * Whether the page showed the cart's total in each state (the platform's total or subtotal, in
 * the visitor's currency): a stale or miscalculated total is a wrong promise at checkout.
 */
export function judgeTotals(states: readonly { label: string; view: CartView }[]): Outcome {
  const shown = states.filter((state) => state.view.totals.length > 0);
  const first = states[0];
  if (!first || shown.length === 0) {
    return skipped('An item in the cart', 'No cart total found on the cart page');
  }
  const wrong = states.filter(({ view }) => {
    const decimals = currencyDecimals(view.cart.currency);
    return !(
      showsAmount(view.totals, view.cart.total, decimals) ||
      showsAmount(view.totals, view.cart.subtotal, decimals)
    );
  });
  return {
    status: wrong.length === 0 ? 'PASSED' : 'FAILED',
    preconditions: 'One item in the cart',
    pageUrl: null,
    target: TOTALS,
    action: `Read the cart total ${states.map((state) => state.label).join(', ')}`,
    expected: 'The total shown equals the cart’s total each time',
    actual:
      wrong.length === 0
        ? `Shown correctly in ${states.length} states`
        : `Wrong in ${wrong.length} of ${states.length} states`,
    failureReason: wrong.length === 0 ? null : 'The cart page shows another total than the cart',
    details: wrong.map(
      ({ label, view }) =>
        `${label}: the cart totals ${formatMoney(view.cart.total, view.cart)}, the page shows “${view.totals.join(' | ').slice(0, 160)}”`,
    ),
  };
}

/**
 * A free-shipping message: how much more to spend (and the threshold, when the message states
 * it), reached, or no progress shown.
 */
type FreeShippingReading = { remaining: number; threshold: number | null } | 'REACHED' | null;

const PROGRESS_WORDS = /\b(more|away|spend|add|remaining|left|until|to go|unlock)\b/i;
const REACHED_WORDS =
  /unlocked|qualif|you(?:'|’)ve got|you get|you have|eligible|congrat|enjoy|earned/i;

export function readFreeShipping(text: string | null, decimals: number): FreeShippingReading {
  if (!text) {
    return null;
  }
  const amounts = amountsIn(text, decimals);
  if (amounts.length > 0 && PROGRESS_WORDS.test(text)) {
    // “Spend $52 more for free shipping (orders over $100)”: the smaller amount is what's left.
    const remaining = Math.min(...amounts);
    const threshold = amounts.length > 1 ? Math.max(...amounts) : null;
    return remaining > 0 ? { remaining, threshold } : 'REACHED';
  }
  // “Free shipping on orders over $100” is a policy line, not progress.
  return amounts.length === 0 && REACHED_WORDS.test(text) ? 'REACHED' : null;
}

/**
 * Free-shipping progress math: the threshold is the one the message states, or what's left plus
 * the cart total in the first state that shows it; every state must ask for exactly the rest (or
 * say it's reached once the total passes the threshold). Without a stated threshold it takes two
 * cart totals to check anything.
 */
export function judgeFreeShipping(states: readonly { label: string; view: CartView }[]): Outcome {
  const first = states[0];
  const decimals = currencyDecimals(first?.view.cart.currency ?? null);
  const readings = states.map((state) => ({
    ...state,
    reading: readFreeShipping(state.view.freeShipping, decimals),
  }));
  if (!first || readings[0]?.reading === null) {
    return skipped('An item in the cart', 'No free-shipping progress shown on the cart page');
  }
  const base = readings.find(
    (
      state,
    ): state is (typeof readings)[number] & {
      reading: { remaining: number; threshold: number | null };
    } => state.reading !== null && state.reading !== 'REACHED',
  );
  if (!base) {
    return skipped('An item in the cart', 'Free shipping is already reached with one item');
  }
  if (base.reading.threshold === null && readings.length < 2) {
    return skipped(
      'An item in the cart',
      'The quantity couldn’t be changed, so the free-shipping math can’t be checked',
    );
  }
  const threshold = base.reading.threshold ?? base.view.cart.total / 100 + base.reading.remaining;
  const tolerance = Math.max(0.011, threshold * 0.01);
  const money = (amount: number) => formatMoney(Math.round(amount * 100), first.view.cart);
  const problems = readings.flatMap(({ label, view, reading }) => {
    const expected = Math.max(0, threshold - view.cart.total / 100);
    const total = money(view.cart.total / 100);
    if (reading === null) {
      return expected > tolerance ? [`${label}: at ${total} the progress message is gone`] : [];
    }
    if (reading === 'REACHED') {
      return expected > tolerance
        ? [
            `${label}: at ${total} it says free shipping is reached, but ${money(expected)} is missing`,
          ]
        : [];
    }
    return Math.abs(reading.remaining - expected) > tolerance
      ? [
          `${label}: at ${total} it asks for ${money(reading.remaining)} more; ${money(expected)} would reach the ${money(threshold)} threshold`,
        ]
      : [];
  });
  return {
    status: problems.length === 0 ? 'PASSED' : 'FAILED',
    preconditions: `One item in the cart; free shipping from about ${money(threshold)}`,
    pageUrl: null,
    target: 'Free-shipping message',
    action: `Read the free-shipping progress ${states.map((state) => state.label).join(', ')}`,
    expected: 'What’s left to spend plus the cart total stays at the threshold',
    actual:
      problems.length === 0
        ? `Adds up in ${states.length} states`
        : `Wrong in ${problems.length} of ${states.length} states`,
    failureReason:
      problems.length === 0 ? null : 'The free-shipping progress doesn’t match the cart total',
    details: problems,
  };
}

/** Changes the marked line's quantity by one, with its +/− button or by typing. */
async function stepQuantity(
  page: Page,
  by: 1 | -1,
  current: number,
  variantId: number,
): Promise<{ how: string; refusal: string | null } | null> {
  const line = page.locator(`[${LINE_MARK}]`).first();
  const button = line.locator(by > 0 ? PLUS : MINUS).first();
  const refusals: string[] = [];
  const onResponse = (response: Response) => {
    if (
      /\/cart\/(change|update)(\.js)?$/.test(new URL(response.url()).pathname) &&
      response.status() === 422
    ) {
      response
        .json()
        .then((body: unknown) => {
          const record = isRecord(body) ? body : {};
          refusals.push(textOf(record.description) || textOf(record.message) || 'HTTP 422');
        })
        .catch(() => refusals.push('HTTP 422'));
    }
  };
  page.on('response', onResponse);
  try {
    let how: string;
    if ((await button.isVisible().catch(() => false)) && (await button.isEnabled())) {
      await button.click();
      how = by > 0 ? 'the “+” button' : 'the “−” button';
    } else {
      const field = line.locator(QUANTITY_INPUT).first();
      if (!(await field.isVisible().catch(() => false))) {
        return null;
      }
      await field.fill(String(current + by));
      await field.press('Tab');
      how = 'the quantity field';
    }
    await cartSettles(page, (cart) => quantityOf(cart, variantId) === current + by);
    const notice = await page
      .locator('[role="alert"], [class*="error" i]')
      .filter({ hasText: QUANTITY_CAP, visible: true })
      .first()
      .textContent({ timeout: 500 })
      .catch(() => null);
    return { how, refusal: refusals[0] ?? notice?.trim().slice(0, 200) ?? null };
  } finally {
    page.off('response', onResponse);
  }
}

/** How long something folded away may take to open (ms). */
const OPENS_MS = 6_000;

/** Accordions animate open, and some hide once more what they just showed: in sight for good, or not. */
async function staysVisible(field: Locator): Promise<boolean> {
  const deadline = Date.now() + OPENS_MS;
  for (let seen = 0; Date.now() < deadline; ) {
    seen = (await field.isVisible()) ? seen + 1 : 0;
    if (seen === 3) {
      return true;
    }
    await field.page().waitForTimeout(100);
  }
  return false;
}

/** Opens the discount field if it's folded away; null when there is none. */
async function discountField(page: Page): Promise<Locator | null> {
  // The cart page's own field first: a drawer may carry a hidden one too.
  const inMain = page.locator('main').locator(DISCOUNT_INPUT).first();
  const input = (await inMain.count()) > 0 ? inMain : page.locator(DISCOUNT_INPUT).first();
  if ((await input.count()) === 0) {
    return null;
  }
  if (await input.isVisible()) {
    return input;
  }
  const summary = input.locator('xpath=ancestor::details[1]/summary');
  if ((await summary.count()) > 0) {
    await summary.first().click();
  } else {
    await page
      .getByRole('button', { name: /discount|coupon|promo/i })
      .first()
      .click({ timeout: 2_000 })
      .catch(() => undefined);
  }
  return (await staysVisible(input)) ? input : null;
}

/** Visible message texts around the discount field and in live regions. */
function messagesNear(field: Locator): Promise<string[]> {
  return field.evaluate((element) => {
    const visible = (node: Element) =>
      node.checkVisibility ? node.checkVisibility() : node.getClientRects().length > 0;
    // The whole discount block: its message often sits beside the field's form, not in it.
    let container: Element = element.parentElement ?? document.body;
    for (
      let node = element.parentElement, depth = 0;
      node && depth < 6 && node.tagName !== 'MAIN' && node !== document.body;
      node = node.parentElement, depth += 1
    ) {
      if (node.tagName === 'FORM' && node.querySelector('[name="checkout"]')) {
        break;
      }
      if (
        node.tagName === 'DETAILS' ||
        /discount|coupon|promo/i.test(`${node.className} ${node.id}`)
      ) {
        container = node;
      }
    }
    const nodes = [
      ...container.querySelectorAll('*'),
      ...document.querySelectorAll('[role="alert"], [role="status"], [aria-live]'),
    ];
    const texts = nodes
      .filter(visible)
      .map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim())
      .filter((text) => text.length > 0 && text.length < 300);
    return [...new Set(texts)];
  });
}

/**
 * Enters a made-up code and expects the shopper to be told it doesn't work (PRD §4.4 “where
 * safely testable”: only a code that can't exist, applied through the cart, never at checkout).
 */
async function tryInvalidCode(ctx: Ctx, page: Page, before: CartState): Promise<Outcome> {
  const field = await discountField(page);
  if (!field) {
    return skipped('An item in the cart', 'No discount code field on the cart page');
  }
  const submit = await field.evaluate((element, mark) => {
    const input = element as HTMLInputElement;
    const container =
      input.closest('form, details, [class*="discount" i], [class*="coupon" i]') ??
      input.parentElement;
    const buttons = [
      ...(container?.querySelectorAll<HTMLElement>('button, input[type="submit"]') ?? []),
    ].filter((button) => button.getAttribute('name') !== 'checkout');
    const label = (button: HTMLElement) =>
      `${button.textContent ?? ''} ${button.getAttribute('aria-label') ?? ''} ${(button as HTMLInputElement).value ?? ''}`;
    const apply =
      buttons.find((button) => /apply|redeem|use|submit|add/i.test(label(button))) ??
      buttons.find((button) => button.getAttribute('type') === 'submit') ??
      null;
    apply?.setAttribute(mark, '');
    // Enter is safe only in a form of its own: in the cart form it would press “Check out”.
    return {
      apply: apply !== null,
      ownForm: input.form !== null && input.form.querySelector('[name="checkout"]') === null,
    };
  }, APPLY_MARK);
  if (!submit.apply && !submit.ownForm) {
    return skipped('An item in the cart', 'No way to apply a code outside the checkout form');
  }
  const code = `QA-INVALID-${randomBytes(3).toString('hex').toUpperCase()}`;
  const earlier = await messagesNear(field);
  await field.fill(code);
  await beforeCartWrite(ctx);
  if (submit.apply) {
    await page.locator(`[${APPLY_MARK}]`).first().click();
  } else {
    await field.press('Enter');
  }
  await waitForQuietNetwork(page, 400, 10_000);
  const after = await readCart(page);
  const messages = (await messagesNear(field)).filter((text) => !earlier.includes(text));
  // The most specific message: the error itself, not the block around it.
  const explained = messages
    .filter((text) => INVALID_CODE.test(text))
    .sort((a, b) => a.length - b.length)[0];
  const accepted =
    after.codes.some((entry) => entry.code.toUpperCase() === code && entry.applicable) ||
    after.total !== before.total;
  const status = explained && !accepted ? 'PASSED' : 'FAILED';
  return {
    status,
    preconditions: 'One item in the cart',
    pageUrl: null,
    target: DISCOUNT_INPUT.split(', ')[0] ?? DISCOUNT_INPUT,
    action: `Apply the made-up code ${code}`,
    expected: 'A message says the code isn’t valid; the total stays the same',
    actual: accepted
      ? `The cart took the code (total ${formatMoney(before.total, before)} → ${formatMoney(after.total, after)})`
      : explained
        ? `“${explained.slice(0, 120)}”`
        : 'No message',
    failureReason:
      status === 'PASSED'
        ? null
        : accepted
          ? 'A code that doesn’t exist changed the cart'
          : 'Shoppers aren’t told their code didn’t work',
    details: messages.slice(0, 5),
  };
}

/** Clicks the marked line's remove control; false when it has none. */
async function removeLine(ctx: Ctx, page: Page): Promise<boolean> {
  const control = page.locator(`[${LINE_MARK}]`).first().locator(REMOVE).first();
  if (!(await control.isVisible().catch(() => false))) {
    return false;
  }
  await beforeCartWrite(ctx);
  await control.click();
  await page.waitForLoadState('load').catch(() => undefined);
  await cartSettles(page, (cart) => cart.itemCount === 0);
  return true;
}

/** The cart page's own steps, in the cart visit (`cart.ts`). */
export const CART_PAGE_STEPS = [
  { testId: 'cart.page_line', name: 'Cart page shows the added item' },
  { testId: 'cart.persistence', name: 'Cart survives a reload' },
  { testId: 'cart.quantity', name: 'Quantity buttons change the cart' },
  { testId: 'cart.subtotal', name: 'Cart total follows the cart' },
  { testId: 'cart.free_shipping', name: 'Free-shipping progress adds up' },
  { testId: 'cart.discount_invalid', name: 'An invalid discount code is explained' },
] as const;

/**
 * The cart page (P9-02), with one item in the cart: the page is revisited, the quantity raised and
 * lowered and a made-up discount code tried — each step one test, judged by `/cart.js` and the
 * page together. Steps judged before a block aren't repeated, so the cart is changed no more than
 * it has to be.
 */
export async function cartPageSteps(
  ctx: Ctx,
  page: Page,
  added: AddedItem,
  record: RecordStep,
  judged: (testId: UxTestId) => boolean,
): Promise<void> {
  const cartUrl = `${ctx.plan.origin}/cart`;
  const { variantId, path } = added;
  const look = async () => {
    await open(ctx, page, cartUrl);
    return viewCart(page, path);
  };
  /** The same view, or one with the item put back when the cart lost it: the rest needs it. */
  const withItem = async (seen: CartView) => {
    if (quantityOf(seen.cart, variantId) > 0) {
      return seen;
    }
    await beforeCartWrite(ctx);
    await addFromPage(page, variantId);
    const restored = await look();
    if (quantityOf(restored.cart, variantId) === 0) {
      throw new Error('The item could not be put back in the cart for this journey');
    }
    return restored;
  };
  const opened = await look();
  await recordLine(record, opened, variantId, cartUrl);
  let view = await withItem(opened);
  if (!judged('cart.persistence')) {
    const again = await look();
    await recordPersistence(record, view, again, cartUrl);
    view = await withItem(again);
  }
  if (!judged('cart.free_shipping')) {
    const states = [
      { label: 'with 1 item', view },
      ...(await changeQuantities(ctx, page, record, view, variantId, path)),
    ];
    await record('cart.subtotal', { ...judgeTotals(states), pageUrl: cartUrl });
    await record('cart.free_shipping', { ...judgeFreeShipping(states), pageUrl: cartUrl });
    view = states[states.length - 1]?.view ?? view;
  }
  if (!judged('cart.discount_invalid')) {
    await record('cart.discount_invalid', {
      ...(await tryInvalidCode(ctx, page, view.cart)),
      pageUrl: cartUrl,
    });
  }
}

async function recordLine(
  record: RecordStep,
  view: CartView,
  variantId: number,
  cartUrl: string,
): Promise<void> {
  const kept = quantityOf(view.cart, variantId) > 0;
  const shown = kept && (view.lines > 0 || view.linksToProduct > 0);
  await record('cart.page_line', {
    status: shown ? 'PASSED' : 'FAILED',
    preconditions: 'One item in the cart',
    pageUrl: cartUrl,
    target: CART_LINES,
    action: 'Open the cart page',
    expected: 'The cart lists the item',
    actual: `${view.lines} cart lines, ${view.linksToProduct} links to the product`,
    failureReason: shown
      ? null
      : kept
        ? 'The cart page does not show the item that is in the cart'
        : 'The item that was added is gone when the cart page opens',
    details: [],
  });
}

async function recordPersistence(
  record: RecordStep,
  first: CartView,
  again: CartView,
  cartUrl: string,
): Promise<void> {
  const kept = again.cart.itemCount === first.cart.itemCount && again.lines > 0;
  await record('cart.persistence', {
    status: kept ? 'PASSED' : 'FAILED',
    preconditions: `${first.cart.itemCount} item in the cart`,
    pageUrl: cartUrl,
    target: 'Cart page, opened again',
    action: 'Open the cart page again',
    expected: 'The same items, still listed',
    actual: `item count ${first.cart.itemCount} → ${again.cart.itemCount}; ${again.lines} cart lines shown`,
    failureReason: kept ? null : 'The cart is lost when shoppers come back to it',
    details: [],
  });
}

/** Raises then lowers the line's quantity; records the quantity test, returns the new states. */
async function changeQuantities(
  ctx: Ctx,
  page: Page,
  record: RecordStep,
  start: CartView,
  variantId: number,
  path: string,
): Promise<{ label: string; view: CartView }[]> {
  const quantity = quantityOf(start.cart, variantId);
  await beforeCartWrite(ctx);
  const up = await stepQuantity(page, 1, quantity, variantId);
  if (!up) {
    await record(
      'cart.quantity',
      skipped('One item in the cart', 'No quantity buttons or field on the cart line'),
    );
    return [];
  }
  const raised = await viewCart(page, path);
  const states = [{ label: 'after +1', view: raised }];
  const mismatch = (view: CartView, expected: number) =>
    quantityOf(view.cart, variantId) !== expected ||
    (view.quantity !== null && view.quantity !== expected);
  if (quantityOf(raised.cart, variantId) === quantity && up.refusal) {
    await record(
      'cart.quantity',
      skipped(
        'One item in the cart',
        `The store caps how many can be bought: ${up.refusal}`.slice(0, 300),
      ),
    );
    return states;
  }
  let down: Awaited<ReturnType<typeof stepQuantity>> = null;
  if (!mismatch(raised, quantity + 1)) {
    await beforeCartWrite(ctx);
    down = await stepQuantity(page, -1, quantity + 1, variantId);
  }
  const lowered = down ? await viewCart(page, path) : null;
  if (lowered) {
    states.push({ label: 'after −1', view: lowered });
  }
  const problems = [
    ...(mismatch(raised, quantity + 1)
      ? [
          `After ${up.how}: the cart has ${quantityOf(raised.cart, variantId)}, the page shows ${raised.quantity ?? '—'} (expected ${quantity + 1})`,
        ]
      : []),
    ...(lowered && mismatch(lowered, quantity)
      ? [
          `After ${down?.how}: the cart has ${quantityOf(lowered.cart, variantId)}, the page shows ${lowered.quantity ?? '—'} (expected ${quantity})`,
        ]
      : []),
  ];
  await record('cart.quantity', {
    status: problems.length === 0 ? 'PASSED' : 'FAILED',
    preconditions: `${quantity} of the item in the cart`,
    pageUrl: null,
    target: `${PLUS.split(', ')[0]} / ${MINUS.split(', ')[0]}`,
    action: `Raise the quantity with ${up.how}${down ? `, lower it with ${down.how}` : ''}`,
    expected: `The cart and the page show ${quantity + 1}, then ${quantity}`,
    actual:
      problems.length === 0
        ? `${quantity} → ${quantity + 1} → ${quantity} in the cart and on the page`
        : `${problems.length} step${problems.length === 1 ? '' : 's'} went wrong`,
    failureReason: problems.length === 0 ? null : 'Changing the quantity doesn’t update the cart',
    details: problems,
  });
  return states;
}

/** Takes the one item out with the line's remove control (the last change of the cart visit). */
export async function removeStep(ctx: Ctx, page: Page, path: string): Promise<Outcome> {
  const cartUrl = `${ctx.plan.origin}/cart`;
  // Other steps may have left the cart page, or changed it since the line was found.
  if (page.url() !== cartUrl) {
    await open(ctx, page, cartUrl);
  }
  await viewCart(page, path);
  if (!(await removeLine(ctx, page))) {
    return {
      ...skipped('One item in the cart', 'No remove control on the cart line'),
      pageUrl: cartUrl,
    };
  }
  const after = await viewCart(page, path);
  const removed = after.cart.itemCount === 0 && after.lines === 0;
  return {
    status: removed ? 'PASSED' : 'FAILED',
    preconditions: 'One item in the cart',
    pageUrl: cartUrl,
    target: REMOVE.split(', ')[0] ?? REMOVE,
    action: 'Remove the line',
    expected: 'The cart is empty and the page no longer lists the item',
    actual: `item count ${after.cart.itemCount}; ${after.lines} cart lines shown`,
    failureReason: removed
      ? null
      : after.cart.itemCount === 0
        ? 'The item left the cart, but the page still shows it'
        : 'Removing doesn’t take the item out of the cart',
    details: [],
  };
}
