import { simhash, wordsOf } from '@qa/core';
import { load } from 'cheerio';
import { describe, expect, it } from 'vitest';
import { contentBlocks } from '../src/index.js';

const hamming = (a: string, b: string): number => {
  let distance = 0;
  for (let index = 0; index < a.length; index += 8) {
    let x =
      (Number.parseInt(a.slice(index, index + 8), 16) ^
        Number.parseInt(b.slice(index, index + 8), 16)) >>>
      0;
    while (x) {
      x &= x - 1;
      distance += 1;
    }
  }
  return distance;
};

const DESCRIPTION =
  'Our linen shirt is woven from European flax that softens with every wash. A relaxed fit, mother of pearl buttons and a breathable weave keep it cool on warm days and easy to layer when the evening turns.';

describe('main-text fingerprints (P7-03)', () => {
  it('splits the main content into blocks and skips labels, chrome and scripts', () => {
    const $ = load(`<html><body><header><p>Free shipping on every order today only</p></header>
<main><h1>Linen Shirt</h1><p>${DESCRIPTION}</p><ul><li>Machine wash cold, line dry</li><li>Size</li></ul>
<button>Add to cart</button><script>var tracking = "not content at all here";</script></main>
<footer><p>Copyright Linen Company all rights reserved</p></footer></body></html>`);
    const blocks = contentBlocks($);
    expect(blocks.map(([, , words]) => words)).toEqual([wordsOf(DESCRIPTION).length, 5, 3]);
    expect(
      blocks.every(([hash, sim]) => /^[0-9a-f]{8}$/.test(hash) && /^[0-9a-f]{16}$/.test(sim)),
    ).toBe(true);
    // Same text, same fingerprint.
    expect(contentBlocks(load(`<main><p>${DESCRIPTION}</p></main>`))[0]).toEqual(blocks[0]);
  });

  it('keeps SimHash close for small edits and far apart for different text', () => {
    const base = wordsOf(DESCRIPTION);
    const edited = wordsOf(DESCRIPTION.replace('linen shirt', 'hemp shirt'));
    const other = wordsOf(
      'Stainless steel water bottle with double wall vacuum insulation keeps drinks cold for twenty four hours and hot for twelve, with a leak proof lid and a powder coated grip.',
    );
    expect(hamming(simhash(base), simhash(base))).toBe(0);
    expect(hamming(simhash(base), simhash(edited))).toBeLessThanOrEqual(10);
    expect(hamming(simhash(base), simhash(other))).toBeGreaterThan(16);
  });
});
