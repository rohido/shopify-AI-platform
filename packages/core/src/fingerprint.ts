/**
 * Text and image fingerprints shared by the crawler (page text, P7-03) and the engine (product
 * descriptions P8-05, image hashes P8-04): a 64-bit SimHash of word shingles, and the bit distance
 * between two 64-bit fingerprints written as 16 hex digits.
 */

const SHINGLE = 3;

/** Lowercase words (letters and digits in any script), punctuation dropped. */
export function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** 32-bit FNV-1a of a string. */
export function fnv1a(text: string, seed = 0x811c9dc5): number {
  let hash = seed;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Murmur3 finalizer: spreads FNV's bits so the two lanes behave like independent hashes. */
function mix(value: number): number {
  let hash = value;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

export const hex32 = (value: number): string => value.toString(16).padStart(8, '0');

/** 64-bit SimHash of the word shingles, as 16 hex digits (high lane first). */
export function simhash(words: readonly string[]): string {
  const weights = new Array<number>(64).fill(0);
  const count = Math.max(1, words.length - SHINGLE + 1);
  for (let index = 0; index < count; index += 1) {
    const shingle = words.slice(index, index + SHINGLE).join(' ');
    const lanes = [mix(fnv1a(shingle, 0x811c9dc5)), mix(fnv1a(shingle, 0x9747b28c))];
    for (let bit = 0; bit < 64; bit += 1) {
      const lane = lanes[bit >> 5] ?? 0;
      weights[bit] = (weights[bit] ?? 0) + ((lane >>> (bit & 31)) & 1 ? 1 : -1);
    }
  }
  const lanes = [0, 0];
  for (let bit = 0; bit < 64; bit += 1) {
    if ((weights[bit] ?? 0) > 0) {
      lanes[bit >> 5] = ((lanes[bit >> 5] ?? 0) | (1 << (bit & 31))) >>> 0;
    }
  }
  return `${hex32(lanes[0] ?? 0)}${hex32(lanes[1] ?? 0)}`;
}

function popcount(value: number): number {
  let x = value - ((value >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) & 0xff;
}

const HEX64 = /^[0-9a-f]{16}$/i;

/** Differing bits between two 64-bit fingerprints (16 hex digits); 64 when either is malformed. */
export function hexDistance(a: string, b: string): number {
  if (!HEX64.test(a) || !HEX64.test(b)) {
    return 64;
  }
  const lane = (value: string, from: number) => Number.parseInt(value.slice(from, from + 8), 16);
  return popcount((lane(a, 0) ^ lane(b, 0)) >>> 0) + popcount((lane(a, 8) ^ lane(b, 8)) >>> 0);
}
