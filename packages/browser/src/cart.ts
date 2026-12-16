import type { Locator, Page } from 'playwright-core';
import { StoreBlockedError } from './blocked.js';
import { CART_PAGE_STEPS, cartPageSteps, removeStep } from './cart-page.js';
import {
  type AddedItem,
  CART_LINES,
  cartSettles,
  quantityOf,
  readCart,
  watchCartWrites,
} from './cart-state.js';
import { type PageSession, refusedSince, SUBMISSION_MS } from './session.js';
import {
  beforeCartWrite,
  CHECKOUT,
  type Ctx,
  clearCart,
  inSessionSteps,
  type Outcome,
  open,
  type RecordStep,
  skipped,
  unfinished,
} from './ux-session.js';
import type { UxTestId, UxTestResult } from './ux-types.js';

/**
 * The cart visit (P5-06 add to cart and checkout, P9-02 the cart itself): one item added, looked at,
 * changed, taken to the checkout's door and removed, in one session like a shopper's. Every step is
 * judged by the cart the platform reports (`/cart.js`) and by what the page shows for it, never by a
 * click. Changes to the cart are few and paced: they are what brings up a store's bot check (D-054).
 */

const ADD_FORM = 'form[action*="/cart/add"]';
const ADD_BUTTON = `${ADD_FORM} [type="submit"], ${ADD_FORM} button[name="add"], button[name="add"]`;
const CHECKOUT_BUTTONS = 'button[name="checkout"], input[name="checkout"], a[href*="/checkout"]';
/** The header's cart control, most specific first: a drawer toggle before a plain cart link. */
const CART_TRIGGERS = [
  'header [aria-controls*="cart" i]',
  'header button[aria-label*="cart" i]',
  '#cart-icon-bubble',
  'header [data-cart-toggle]',
  'header a[href$="/cart"]',
  'header a[href*="/cart?"]',
];
const DRAWER =
  'dialog[open], [aria-modal="true"], cart-drawer, cart-drawer-component, [id*="cart-drawer" i], [class*="cart-drawer" i], [data-cart-drawer]';
/** How many product pages the cart journey tries before giving up on finding one in stock. */
const MAX_CART_CANDIDATES = 4;

/** The add button is there and usable (sold-out pages disable it or say so). */
async function canAdd(page: Page): Promise<boolean> {
  const button = page.locator(ADD_BUTTON).first();
  if (!(await button.count()) || !(await button.isEnabled().catch(() => false))) {
    return false;
  }
  const text = (await button.textContent().catch(() => '')) ?? '';
  return !/sold out|unavailable|out of stock/i.test(text);
}

/** Add to cart (P5-06): the first sampled product page that can be added, checked in the cart. */
async function addToCart(
  ctx: Ctx,
  page: Page,
  candidates: readonly string[],
): Promise<{ outcome: Outcome; added: AddedItem | null }> {
  // A sold-out product can't be added: try the next sampled one.
  let url: string | null = null;
  for (const candidate of candidates) {
    await open(ctx, page, candidate);
    if ((await page.locator(ADD_FORM).count()) > 0 && (await canAdd(page))) {
      url = candidate;
      break;
    }
  }
  if (url === null) {
    const outcome = {
      ...skipped(
        'A product page with an add-to-cart button for a variant in stock',
        `None of ${candidates.length} sampled product pages could be added to the cart (sold out or no add-to-cart form)`,
      ),
      pageUrl: candidates[0] ?? null,
    };
    return { outcome, added: null };
  }
  const path = new URL(page.url()).pathname;
  const variantId =
    Number(
      await page
        .locator(ADD_FORM)
        .first()
        .locator('[name="id"]')
        .first()
        .inputValue()
        .catch(() => 'NaN'),
    ) || null;
  const before = await readCart(page);
  await beforeCartWrite(ctx);
  await page.locator(ADD_BUTTON).first().click();
  // The theme may navigate (cart page) or update a drawer; either way the cart is the truth.
  // Real stores can take seconds to send and answer the add request the click started.
  await page.waitForLoadState('load').catch(() => undefined);
  await cartSettles(page, (cart) => cart.itemCount > before.itemCount);
  const cart = await readCart(page);
  const inCart =
    variantId === null
      ? cart.itemCount === before.itemCount + 1
      : quantityOf(cart, variantId) === quantityOf(before, variantId) + 1;
  const variant = variantId ?? cart.lines[0]?.variantId ?? null;
  const outcome: Outcome = {
    status: inCart ? 'PASSED' : 'FAILED',
    preconditions: `Product page ${path}, empty cart`,
    pageUrl: url,
    target: ADD_BUTTON.split(', ')[0] ?? ADD_BUTTON,
    action: 'Click “Add to cart” for the selected variant',
    expected: `/cart.js item count rises by 1${variantId ? ` with variant ${variantId}` : ''}`,
    actual: `item count ${before.itemCount} → ${cart.itemCount}; variants in cart: ${cart.lines.map((line) => line.variantId).join(', ') || 'none'}`,
    failureReason: inCart ? null : 'The button responded but the cart did not change',
    details: [],
  };
  return {
    outcome,
    added: inCart && variant !== null ? { url, path, variantId: variant } : null,
  };
}

/** Whether a large drawer or dialog is open on screen; its text when it is. */
function openDrawerText(page: Page): Promise<string | null> {
  return page.evaluate((selector) => {
    for (const element of document.querySelectorAll(selector)) {
      const box = element.getBoundingClientRect();
      const shown = element.checkVisibility
        ? element.checkVisibility()
        : element.getClientRects().length > 0;
      if (
        shown &&
        box.width > 150 &&
        box.height > 150 &&
        box.right > 0 &&
        box.left < innerWidth &&
        box.bottom > 0 &&
        box.top < innerHeight
      ) {
        return (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 2_000);
      }
    }
    return null;
  }, DRAWER);
}

/** The cart drawer (P9-02): the header's cart button opens a drawer that lists the cart. */
async function cartDrawer(ctx: Ctx, page: Page, added: AddedItem): Promise<Outcome> {
  // Load the page again so the header and the drawer reflect the cart.
  await open(ctx, page, added.url);
  const cart = await readCart(page);
  const title = cart.lines[0]?.title ?? '';
  let trigger: { selector: string; locator: Locator } | null = null;
  for (const selector of CART_TRIGGERS) {
    const locator = page.locator(selector).filter({ visible: true }).first();
    if ((await locator.count()) > 0) {
      trigger = { selector, locator };
      break;
    }
  }
  if (!trigger) {
    return {
      ...skipped('One item in the cart', 'No cart button in the header'),
      pageUrl: added.url,
    };
  }
  await trigger.locator.click({ noWaitAfter: true });
  let drawer: string | null = null;
  let navigated = false;
  for (let wait = 0; wait < 20 && drawer === null && !navigated; wait += 1) {
    await page.waitForTimeout(200);
    navigated = new URL(page.url()).pathname.replace(/\/$/, '') === '/cart';
    drawer = navigated ? null : await openDrawerText(page);
  }
  if (navigated) {
    return {
      ...skipped('One item in the cart', 'The theme opens the cart page instead of a drawer'),
      pageUrl: added.url,
    };
  }
  const lists =
    drawer !== null && title !== '' && drawer.toLowerCase().includes(title.toLowerCase());
  return {
    status: lists ? 'PASSED' : 'FAILED',
    preconditions: `One item in the cart (${title || 'unnamed'})`,
    pageUrl: added.url,
    target: trigger.selector,
    action: 'Click the cart button in the header',
    expected: 'A cart drawer opens and lists the item',
    actual:
      drawer === null
        ? 'Nothing opened'
        : lists
          ? `A drawer opened listing ${title}`
          : 'A drawer opened without the item',
    failureReason:
      drawer === null
        ? 'The cart button opens neither a drawer nor the cart page'
        : lists
          ? null
          : 'The cart drawer doesn’t show what’s in the cart',
    details: drawer !== null && !lists ? [drawer.slice(0, 300)] : [],
  };
}

/** Checkout initiation (P5-06): the cart's checkout button heads to checkout; we stop there. */
async function checkoutReachable(ctx: Ctx, session: PageSession): Promise<Outcome> {
  if (ctx.plan.checkoutOff) {
    return skipped('A store that takes orders', ctx.plan.checkoutOff);
  }
  const { page } = session;
  const cartUrl = `${ctx.plan.origin}/cart`;
  await open(ctx, page, cartUrl);
  const button = page.locator(CHECKOUT_BUTTONS).first();
  if (!(await button.isVisible().catch(() => false))) {
    return {
      status: 'FAILED',
      preconditions: 'One item in the cart',
      pageUrl: cartUrl,
      target: CHECKOUT_BUTTONS,
      action: 'Look for the checkout button',
      expected: 'A visible checkout button',
      actual: 'No checkout button found',
      failureReason: 'Shoppers cannot start checkout from the cart',
      details: [],
    };
  }
  await beforeCartWrite(ctx);
  const mark = session.log.refusals;
  await button.click({ noWaitAfter: true }).catch(() => undefined);
  // As long as a form submission may take (`submitFromPage`): the store answers in its own time.
  const deadline = Date.now() + SUBMISSION_MS;
  let reached: string | undefined;
  while (Date.now() < deadline && !reached) {
    reached = refusedSince(session.log, mark).find(
      (request) => request.reason === 'FORBIDDEN' && CHECKOUT.test(request.url),
    )?.url;
    await page.waitForTimeout(200);
  }
  // Back to the cart for the evidence screenshot (the checkout itself was never loaded).
  await open(ctx, page, cartUrl);
  return {
    status: reached ? 'PASSED' : 'FAILED',
    preconditions: 'One item in the cart',
    pageUrl: cartUrl,
    target: CHECKOUT_BUTTONS,
    action: 'Click checkout (the test stops at the checkout redirect — no order is placed)',
    expected: 'The browser heads to the checkout',
    actual: reached
      ? `Stopped at ${reached}`
      : `No checkout navigation within ${Math.round(SUBMISSION_MS / 1000)} s`,
    failureReason: reached ? null : 'The checkout button does not lead to checkout',
    details: [],
  };
}

/** An empty cart explains itself. */
async function emptyCart(ctx: Ctx, session: PageSession): Promise<Outcome> {
  const { page } = session;
  const cartUrl = `${ctx.plan.origin}/cart`;
  await open(ctx, page, cartUrl);
  if ((await readCart(page)).itemCount > 0) {
    // The item couldn't be removed through the page.
    await beforeCartWrite(ctx);
    await clearCart(session, ctx.plan.origin);
    await open(ctx, page, cartUrl);
  }
  const lines = await page.locator(CART_LINES).count();
  const text = (await page.locator('main, [role="main"], body').first().textContent()) ?? '';
  const explained = lines === 0 && /empty|no items|nothing in your cart/i.test(text);
  return {
    status: explained ? 'PASSED' : 'FAILED',
    preconditions: 'An empty cart',
    pageUrl: cartUrl,
    target: 'main',
    action: 'Open the cart page',
    expected: 'An empty-cart message and no line items',
    actual:
      lines > 0
        ? `${lines} line items shown`
        : explained
          ? 'Empty-cart message shown'
          : 'No empty-cart message',
    failureReason: explained ? null : 'Visitors with an empty cart get no explanation or next step',
    details: [],
  };
}

const ITEM_STEPS = [
  { testId: 'cart.drawer', name: 'Cart drawer opens and lists the cart' },
  ...CART_PAGE_STEPS,
  { testId: 'checkout.reachable', name: 'Checkout button reaches checkout' },
  { testId: 'cart.remove', name: 'Remove takes the item out' },
] as const;

export const CART_STEPS = [
  { testId: 'cart.add_to_cart', name: 'Add to cart puts the item in the cart' },
  ...ITEM_STEPS,
  { testId: 'cart.empty_state', name: 'Empty cart explains itself' },
] as const;

/** The cart visit, from the product page to the empty cart. */
export function cartJourneys(ctx: Ctx): Promise<UxTestResult[]> {
  // Sampled product pages first, then the variant products (picked for having several variants).
  const candidates = [
    ...new Set([
      ...ctx.plan.pages.filter((page) => page.pageType === 'PRODUCT').map((page) => page.url),
      ...(ctx.plan.variantProducts ?? []).map((plan) => plan.url),
    ]),
  ].slice(0, MAX_CART_CANDIDATES);
  return inSessionSteps(ctx, ctx.plan.desktop, CART_STEPS, async (session, keep, judged) => {
    const { page } = session;
    const writes = watchCartWrites(page);
    // Nothing is held against the store once a change to the cart got no answer.
    const record: RecordStep = (step, outcome) => {
      const unanswered = outcome.status === 'FAILED' ? writes.unanswered() : null;
      return keep(step, unanswered ? unfinished(new Error(unanswered), outcome.pageUrl) : outcome);
    };
    // One part failing unexpectedly doesn't cost the others their verdict.
    const part = async (steps: readonly UxTestId[], work: () => Promise<void>) => {
      if (steps.every(judged)) {
        return;
      }
      try {
        await work();
      } catch (error) {
        if (error instanceof StoreBlockedError || page.isClosed()) {
          throw error;
        }
        for (const step of steps) {
          await record(step, unfinished(error, page.url()));
        }
      }
    };
    const withItem = ITEM_STEPS.map((step) => step.testId);
    // What's left to do needs the item in the cart, also when the add itself has its verdict.
    await part(withItem.every(judged) ? [] : ['cart.add_to_cart', ...withItem], async () => {
      const { outcome, added } =
        candidates.length === 0
          ? { outcome: skipped('A product page', 'No product page was sampled'), added: null }
          : await addToCart(ctx, page, candidates);
      await record('cart.add_to_cart', outcome);
      if (!added) {
        const reason = skipped('A successful add to cart', 'Add to cart did not pass');
        for (const step of withItem) {
          await record(step, reason);
        }
        return;
      }
      await part(['cart.drawer'], async () =>
        record('cart.drawer', await cartDrawer(ctx, page, added)),
      );
      await part(
        CART_PAGE_STEPS.map((step) => step.testId),
        () => cartPageSteps(ctx, page, added, record, judged),
      );
      await part(['checkout.reachable'], async () =>
        record('checkout.reachable', await checkoutReachable(ctx, session)),
      );
      await part(['cart.remove'], async () =>
        record('cart.remove', await removeStep(ctx, page, added.path)),
      );
    });
    await record('cart.empty_state', await emptyCart(ctx, session));
  });
}
