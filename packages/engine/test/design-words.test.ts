import { describe, expect, it } from 'vitest';
import { drawnWeight, sameTypeface } from '../src/design/fonts.js';
import {
  changedWords,
  isPrice,
  keyOf,
  letterCaseOf,
  similarity,
  standsIn,
} from '../src/design/words.js';

describe('words of designs and pages (P10-03)', () => {
  it('reads texts the same whatever their case, quotes and arrows', () => {
    expect(keyOf('  SHOP now → ')).toBe('shop now');
    expect(keyOf('We’re “open”')).toBe(keyOf('we\'re "open"'));
    expect(keyOf('$48.00')).toBe('$48.00');
    expect(keyOf('→')).toBe('');
  });

  it('measures how much two texts share', () => {
    const [a, b] = [keyOf('Free shipping over $50'), keyOf('Free shipping over $75')];
    expect(similarity(a, b)).toBeGreaterThan(0.85);
    expect(similarity(keyOf('Our story'), keyOf('Size guide'))).toBeLessThan(0.3);
    expect(similarity('a', 'b')).toBe(0);
  });

  it('knows prices, numbers and placeholders from the design’s own words', () => {
    for (const price of ['$48.00', 'From Rs. 1,200', '48,00 €', 'USD 20', '₹ 899']) {
      expect(isPrice(price), price).toBe(true);
    }
    for (const text of ['Free shipping on orders over $50', 'Size 42', '100% linen', 'Trousers']) {
      expect(isPrice(text), text).toBe(false);
    }
    for (const text of ['9:41', '24 / 12 / 2026', 'Lorem ipsum dolor sit amet', 'Product title']) {
      expect(standsIn(text), text).toBe(true);
    }
    for (const text of ['Shop now', 'Description', 'Name', 'Product care', 'Title sponsors']) {
      expect(standsIn(text), text).toBe(false);
    }
  });

  it('tells letter cases apart', () => {
    expect(letterCaseOf('SHOP NOW')).toBe('UPPERCASE');
    expect(letterCaseOf('shop now')).toBe('lowercase');
    expect(letterCaseOf('Shop Now')).toBe('Title Case');
    expect(letterCaseOf('Made to Last')).toBe('Title Case');
    expect(letterCaseOf('Shop now')).toBe('Sentence case');
    expect(letterCaseOf('Contact')).toBe('Sentence case');
  });

  it('shows what changed in a long text', () => {
    expect(
      changedWords('Free shipping on orders over $50', 'Free shipping on orders over $75'),
    ).toEqual(['…on orders over $50', '…on orders over $75']);
    expect(changedWords('Our story', 'Our new story')).toEqual(['Our story', 'Our new story']);
  });

  it('recognizes a typeface by its different names', () => {
    for (const [a, b] of [
      ['Proxima Nova', 'proxima-nova'],
      ['Harmonia Sans', 'HarmoniaSansPro-Bold'],
      ['SF Pro Text', '-apple-system'],
      ['Inter', 'Inter Variable'],
    ] as const) {
      expect(sameTypeface(a, b), `${a} / ${b}`).toBe(true);
    }
    expect(sameTypeface('Inter', 'Inter Tight')).toBe(false);
    expect(sameTypeface('Helvetica Neue', 'Arial')).toBe(false);
  });

  it('reads the weight from a font that is loaded per weight', () => {
    expect(drawnWeight({ fontFamily: 'Gilroy-Bold', fontWeight: 400 })).toBe(700);
    expect(drawnWeight({ fontFamily: 'Gilroy SemiBold', fontWeight: 400 })).toBe(600);
    expect(drawnWeight({ fontFamily: 'Gilroy', fontWeight: 400 })).toBe(400);
    expect(drawnWeight({ fontFamily: 'Gilroy-Bold', fontWeight: 500 })).toBe(500);
  });
});
