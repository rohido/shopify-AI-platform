import { describe, expect, it } from 'vitest';
import {
  type CartView,
  judgeFreeShipping,
  judgeTotals,
  readFreeShipping,
} from '../src/cart-page.js';
import { parseCart } from '../src/cart-state.js';

/** A cart page state: the platform's cart (cents) and what the page showed. */
function view(total: number, shown: Partial<CartView> = {}, currency = 'USD'): CartView {
  return {
    cart: {
      itemCount: 1,
      total,
      subtotal: total,
      currency,
      lines: [{ variantId: 41, quantity: 1, linePrice: total, title: 'Linen Shirt' }],
      codes: [],
    },
    quantity: 1,
    totals: [],
    freeShipping: null,
    lines: 1,
    linksToProduct: 1,
    ...shown,
  };
}

describe('cart JSON', () => {
  it('reads Shopify’s cart and tolerates anything else', () => {
    expect(
      parseCart({
        item_count: 2,
        total_price: 9600,
        items_subtotal_price: 9600,
        currency: 'USD',
        items: [{ variant_id: 41, quantity: 2, final_line_price: 9600, product_title: 'Linen' }],
        discount_codes: [{ code: 'NOPE', applicable: false }],
      }),
    ).toEqual({
      itemCount: 2,
      total: 9600,
      subtotal: 9600,
      currency: 'USD',
      lines: [{ variantId: 41, quantity: 2, linePrice: 9600, title: 'Linen' }],
      codes: [{ code: 'NOPE', applicable: false }],
    });
    expect(parseCart('<html>')).toEqual({
      itemCount: 0,
      total: 0,
      subtotal: 0,
      currency: null,
      lines: [],
      codes: [],
    });
  });
});

describe('cart totals', () => {
  it('pass when every state shows the cart’s total, in its currency', () => {
    expect(
      judgeTotals([
        { label: 'with 1 item', view: view(4800, { totals: ['$48.00 USD'] }) },
        { label: 'after +1', view: view(9600, { totals: ['Estimated total', '$96.00 USD'] }) },
      ]).status,
    ).toBe('PASSED');
    expect(
      judgeTotals([{ label: 'with 1 item', view: view(129_999, { totals: ['¥1,300'] }, 'JPY') }])
        .status,
    ).toBe('FAILED');
    expect(
      judgeTotals([{ label: 'with 1 item', view: view(130_000, { totals: ['¥1,300'] }, 'JPY') }])
        .status,
    ).toBe('PASSED');
  });

  it('fail on a stale total and skip a page without one', () => {
    const stale = judgeTotals([
      { label: 'with 1 item', view: view(4800, { totals: ['$48.00'] }) },
      { label: 'after +1', view: view(9600, { totals: ['$48.00'] }) },
    ]);
    expect(stale).toMatchObject({
      status: 'FAILED',
      actual: 'Wrong in 1 of 2 states',
      details: ['after +1: the cart totals 96.00 USD, the page shows “$48.00”'],
    });
    expect(judgeTotals([{ label: 'with 1 item', view: view(4800) }]).status).toBe('SKIPPED');
  });
});

describe('free-shipping progress', () => {
  it('reads what’s left, the stated threshold, or that it’s reached', () => {
    expect(readFreeShipping('Spend $52.00 more for free shipping', 2)).toEqual({
      remaining: 52,
      threshold: null,
    });
    expect(readFreeShipping('You’re ₹1,250 away from free shipping', 2)).toEqual({
      remaining: 1250,
      threshold: null,
    });
    expect(readFreeShipping('Add $52 more to get free shipping on orders over $100', 2)).toEqual({
      remaining: 52,
      threshold: 100,
    });
    expect(readFreeShipping('You’ve unlocked free shipping!', 2)).toBe('REACHED');
    // A policy line isn't progress.
    expect(readFreeShipping('Free shipping on orders over $100', 2)).toBeNull();
    expect(readFreeShipping(null, 2)).toBeNull();
  });

  it('checks that what’s left plus the total stays at the threshold', () => {
    const states = (second: string | null) => [
      {
        label: 'with 1 item',
        view: view(4800, { freeShipping: 'Spend $52.00 more for free shipping' }),
      },
      { label: 'after +1', view: view(9600, { freeShipping: second }) },
    ];
    expect(judgeFreeShipping(states('Spend $4.00 more for free shipping')).status).toBe('PASSED');
    expect(judgeFreeShipping(states('Spend $52.00 more for free shipping'))).toMatchObject({
      status: 'FAILED',
      details: [
        'after +1: at 96.00 USD it asks for 52.00 USD more; 4.00 USD would reach the 100.00 USD threshold',
      ],
    });
    expect(judgeFreeShipping(states(null)).details).toEqual([
      'after +1: at 96.00 USD the progress message is gone',
    ]);
    expect(judgeFreeShipping(states('You’ve unlocked free shipping!')).status).toBe('FAILED');
  });

  it('accepts reaching the threshold and skips what it can’t check', () => {
    expect(
      judgeFreeShipping([
        { label: 'with 1 item', view: view(4800, { freeShipping: 'Spend $52.00 more' }) },
        {
          label: 'after +1',
          view: view(12_000, { freeShipping: 'You’ve unlocked free shipping!' }),
        },
      ]).status,
    ).toBe('PASSED');
    expect(judgeFreeShipping([{ label: 'with 1 item', view: view(4800) }]).actual).toBe(
      'No free-shipping progress shown on the cart page',
    );
    // One total and no stated threshold: nothing to cross-check.
    expect(
      judgeFreeShipping([
        {
          label: 'with 1 item',
          view: view(4800, { freeShipping: 'Spend $52.00 more for free shipping' }),
        },
      ]).status,
    ).toBe('SKIPPED');
    // A stated threshold is checked even in one state.
    expect(
      judgeFreeShipping([
        {
          label: 'with 1 item',
          view: view(4800, { freeShipping: 'Add $60.00 more for free shipping over $100.00' }),
        },
      ]).status,
    ).toBe('FAILED');
  });
});
