import type { ContentBlock } from '@qa/core';
import type { CheerioAPI } from 'cheerio';

/**
 * Main-text fingerprints for duplicate and thin-content checks (P7-03). The page's main content is
 * split into blocks (paragraphs, list items, headings, cells…); each block keeps an exact hash, a
 * 64-bit SimHash of its 3-word shingles and its word count. The text itself is never stored.
 */

/** Elements whose end starts a new block of text. */
const BLOCK_ELEMENTS =
  'p, li, h1, h2, h3, h4, h5, h6, td, th, dd, dt, blockquote, figcaption, pre, div, section, article, tr, label, button, option';
/** Shorter fragments are labels and buttons; they add noise, not content. */
const MIN_BLOCK_WORDS = 3;
const MAX_BLOCKS = 150;
const SHINGLE = 3;

/** The element holding the page's main content, cleaned of chrome and non-text nodes. */
export function mainContent($: CheerioAPI): ReturnType<CheerioAPI> {
  const main = $('main').first();
  const root = main.length > 0 ? main.clone() : $('body').clone();
  root.find('script, style, noscript, template, svg, header, nav, footer').remove();
  return root;
}

/** Lowercase words (letters and digits in any script), punctuation dropped. */
export function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function fnv1a(text: string, seed: number): number {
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

const hex = (value: number): string => value.toString(16).padStart(8, '0');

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
  return `${hex(lanes[0] ?? 0)}${hex(lanes[1] ?? 0)}`;
}

/** Fingerprints of the main-text blocks, in document order (capped). */
export function contentBlocks($: CheerioAPI): ContentBlock[] {
  const root = mainContent($);
  root.find('br').replaceWith('\n');
  root.find(BLOCK_ELEMENTS).append('\n');
  const blocks: ContentBlock[] = [];
  for (const line of root.text().split('\n')) {
    const words = wordsOf(line);
    if (words.length < MIN_BLOCK_WORDS) {
      continue;
    }
    blocks.push([hex(fnv1a(words.join(' '), 0x811c9dc5)), simhash(words), words.length]);
    if (blocks.length >= MAX_BLOCKS) {
      break;
    }
  }
  return blocks;
}
