import type { StructuredOffer, StructuredProduct } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { shownOffers } from '../src/index.js';
import { ORIGIN } from './builders.js';

const offer = (availability: string | null, overrides: Partial<StructuredOffer> = {}) => ({
  price: '10.00',
  priceCurrency: 'INR',
  availability,
  url: null,
  sku: null,
  ...overrides,
});
const item = (...offers: StructuredOffer[]): StructuredProduct => ({
  source: 'JSON_LD',
  type: 'Product',
  name: 'Snowboard',
  imageCount: 1,
  hasDescription: true,
  sku: null,
  gtin: null,
  brand: null,
  offers,
  priceRange: null,
  rating: null,
  reviews: 0,
});
const variant = (id: number, sku: string | null = null) => ({
  externalId: `variant-${id}`,
  storefrontId: String(id),
  sku,
});
const board = { handle: 'Snow-Board', variants: [variant(1, 'S'), variant(2, 'M')] };
const url = `${ORIGIN}/products/snow-board`;

describe('what product pages say about stock', () => {
  it('is read for each variant an offer names, by its link or its SKU', () => {
    const shown = shownOffers(
      [board],
      [
        {
          url: `${ORIGIN}/en-ca/collections/winter/products/snow-board`,
          products: [
            item(offer('OutOfStock', { url: `${url}?variant=1` }), offer('InStock', { sku: 'M' })),
          ],
        },
      ],
    );
    expect([...shown]).toEqual([
      ['variant-1', expect.objectContaining({ available: false, currency: 'INR' })],
      ['variant-2', expect.objectContaining({ available: true })],
    ]);
  });

  it('is left open where an offer says nothing, or nobody knows of which variant', () => {
    const pages = [
      { url, products: [item(offer('OutOfStock'), offer(null, { sku: 'S' }))] },
      { url: `${ORIGIN}/products/unknown`, products: [item(offer('OutOfStock'))] },
      { url: `${ORIGIN}/pages/snow-board`, products: [item(offer('OutOfStock', { sku: 'S' }))] },
    ];
    expect(shownOffers([board], pages).size).toBe(0);
    // With one variant there is no doubt.
    const single = { handle: 'snow-board', variants: [variant(1)] };
    expect(shownOffers([single], pages).get('variant-1')).toEqual({
      available: false,
      pageUrl: url,
      currency: 'INR',
    });
  });

  it('counts a variant as available that is offered anywhere', () => {
    const single = { handle: 'snow-board', variants: [variant(1)] };
    const pages = ['SoldOut', 'InStock', 'OutOfStock'].map((availability) => ({
      url,
      products: [item(offer(availability))],
    }));
    expect(shownOffers([single], pages).get('variant-1')?.available).toBe(true);
  });
});
