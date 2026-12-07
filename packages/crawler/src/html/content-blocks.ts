import { type ContentBlock, fnv1a, hex32, simhash, wordsOf } from '@qa/core';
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

/** The element holding the page's main content, cleaned of chrome and non-text nodes. */
export function mainContent($: CheerioAPI): ReturnType<CheerioAPI> {
  const main = $('main').first();
  const root = main.length > 0 ? main.clone() : $('body').clone();
  root.find('script, style, noscript, template, svg, header, nav, footer').remove();
  return root;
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
    blocks.push([hex32(fnv1a(words.join(' '))), simhash(words), words.length]);
    if (blocks.length >= MAX_BLOCKS) {
      break;
    }
  }
  return blocks;
}
