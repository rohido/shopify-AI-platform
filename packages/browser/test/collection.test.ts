import { describe, expect, it } from 'vitest';
import {
  type CollectionCard,
  cardPrice,
  chooseFilter,
  judgePriceOrder,
  matchesFilter,
  type ProductFacts,
  parseProductFacts,
} from '../src/collection.js';

const card = (title: string, prices: string[], soldOut = false): CollectionCard => ({
  handle: title.toLowerCase().replace(/\s+/g, '-'),
  title,
  prices,
  soldOut,
});

describe('price on a card', () => {
  it('is the lowest amount shown: the sale price or the start of a range', () => {
    expect(cardPrice(card('Tee', ['Sale price $8.00 Regular price $10.00']), 2)).toBe(8);
    expect(cardPrice(card('Board', ['From Rs. 699.95']), 2)).toBe(699.95);
    expect(cardPrice(card('Mug', []), 2)).toBeNull();
  });
});

describe('price order', () => {
  it('passes ascending prices, equal prices and a sold-out tail', () => {
    expect(
      judgePriceOrder([card('A', ['$5']), card('B', ['$5.00']), card('C', ['$9.50'])], 'USD')
        .status,
    ).toBe('PASSED');
    // Sold-out products listed last (a Search & Discovery setting) are sorted on their own.
    expect(
      judgePriceOrder(
        [card('A', ['$5']), card('B', ['$30']), card('C', ['$10'], true), card('D', ['$40'], true)],
        'USD',
      ).status,
    ).toBe('PASSED');
  });

  it('names every product out of order', () => {
    const outcome = judgePriceOrder(
      [card('Board', ['₹1,200.00']), card('Wax', ['₹24.95']), card('Bag', ['₹300.00'])],
      'INR',
    );
    expect(outcome).toMatchObject({
      status: 'FAILED',
      actual: '1 products out of order',
      details: ['“Board” (1200.00 INR) is listed before “Wax” (24.95 INR)'],
    });
    // A sold-out product in the middle isn't excused.
    expect(
      judgePriceOrder([card('A', ['$30'], true), card('B', ['$5']), card('C', ['$10'])], 'USD')
        .status,
    ).toBe('FAILED');
    expect(judgePriceOrder([card('A', ['$5'])], 'USD').status).toBe('SKIPPED');
  });

  it('goes by the platform’s lowest variant price when known (cards may show another variant)', () => {
    // A real store: the wax card shows its first variant (24.95) but its cheapest costs 9.95.
    const cards = [card('Ski Wax', ['Rs. 24.95']), card('Gift Card', ['Rs. 10.00'])];
    expect(judgePriceOrder(cards, 'INR').status).toBe('FAILED');
    const platform = new Map([
      ['ski-wax', { priceMin: 995, available: true }],
      ['gift-card', { priceMin: 1000, available: true }],
    ]);
    expect(judgePriceOrder(cards, 'INR', platform).status).toBe('PASSED');
    // Sold out per the platform, though the card doesn't say so.
    const tail = new Map([
      ['ski-wax', { priceMin: 2495, available: true }],
      ['gift-card', { priceMin: 1000, available: false }],
    ]);
    expect(judgePriceOrder(cards, 'INR', tail).status).toBe('PASSED');
  });
});

describe('storefront filters', () => {
  const product: ProductFacts = {
    title: 'Trail Sneaker',
    vendor: 'Trail Co',
    type: 'Shoes',
    tags: ['Outdoor', 'Winter'],
    available: true,
    options: ['Color', 'Size'],
    variants: [
      { options: ['Black', '42'], available: true },
      { options: ['Sand', '43'], available: false },
    ],
    priceMin: 8900,
  };

  it('are checked against the product data', () => {
    expect(matchesFilter(product, 'filter.v.availability', '1')).toBe(true);
    expect(matchesFilter(product, 'filter.v.availability', '0')).toBe(true);
    expect(matchesFilter(product, 'filter.p.vendor', 'trail co')).toBe(true);
    expect(matchesFilter(product, 'filter.p.product_type', 'Shirts')).toBe(false);
    expect(matchesFilter(product, 'filter.p.tag', 'winter')).toBe(true);
    expect(matchesFilter(product, 'filter.v.option.color', 'Sand')).toBe(true);
    expect(matchesFilter(product, 'filter.v.option.size', 'Black')).toBe(false);
    // Price ranges and metafields can't be confirmed from the product JSON.
    expect(matchesFilter(product, 'filter.v.price.gte', '10')).toBeNull();
    expect(matchesFilter(product, 'filter.p.m.custom.material', 'Wool')).toBeNull();
    expect(
      matchesFilter({ ...product, available: false, variants: [] }, 'filter.v.availability', '1'),
    ).toBe(false);
  });

  it('read Shopify’s product JSON', () => {
    expect(
      parseProductFacts({
        title: 'Wax',
        vendor: 'Rohido',
        type: 'accessories',
        tags: ['Sport'],
        available: false,
        options: ['Title'],
        variants: [{ options: ['Default Title'], available: true }],
      }),
    ).toMatchObject({ type: 'accessories', available: true, options: ['Title'], priceMin: null });
    expect(
      parseProductFacts({
        variants: [
          { price: 2495, available: true },
          { price: 995, available: true },
        ],
      })?.priceMin,
    ).toBe(995);
    expect(parseProductFacts('<html>')).toBeNull();
  });

  it('pick one the product data can confirm, narrowing the list when the counts say so', () => {
    const choices = [
      { index: 0, name: 'filter.v.availability', value: '1', label: 'In stock', count: 5 },
      { index: 1, name: 'filter.v.availability', value: '0', label: 'Out of stock', count: 1 },
      { index: 2, name: 'filter.v.price.gte', value: '', label: 'From', count: null },
      { index: 3, name: 'filter.p.vendor', value: 'Trail Co', label: 'Trail Co', count: 1 },
      { index: 4, name: 'filter.p.product_type', value: 'Shirts', label: 'Shirts', count: 2 },
    ];
    expect(chooseFilter(choices, 5)?.label).toBe('Shirts');
    // Without counts, availability comes first.
    expect(
      chooseFilter(
        choices.map((choice) => ({ ...choice, count: null })),
        5,
      )?.label,
    ).toBe('In stock');
    expect(
      chooseFilter(
        choices.filter((choice) => choice.name === 'filter.v.price.gte'),
        5,
      ),
    ).toBeNull();
  });
});
