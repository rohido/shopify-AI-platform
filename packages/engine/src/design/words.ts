/** What texts say, as far as a comparison of a page with its design goes. */

/** Two texts with the same key read the same: case, quotes, dashes, spaces and edge signs aside. */
export function keyOf(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}\p{Sc}]+|[^\p{L}\p{N}\p{Sc}]+$/gu, '');
}

/** How much two keys have in common (0–1), by the pairs of letters they share. */
export function similarity(a: string, b: string): number {
  if (a === b) {
    return 1;
  }
  if (a.length < 2 || b.length < 2) {
    return 0;
  }
  const pairs = new Map<string, number>();
  for (let at = 0; at < a.length - 1; at += 1) {
    const pair = a.slice(at, at + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  let shared = 0;
  for (let at = 0; at < b.length - 1; at += 1) {
    const pair = b.slice(at, at + 2);
    const left = pairs.get(pair) ?? 0;
    if (left > 0) {
      pairs.set(pair, left - 1);
      shared += 1;
    }
  }
  return (2 * shared) / (a.length + b.length - 2);
}

const CURRENCY = 'usd|eur|gbp|inr|aud|cad|nzd|jpy|aed|sar|sgd|chf|rs\\.?';
const PRICE = new RegExp(
  `(\\p{Sc}\\s?\\d|\\d[\\d.,]*\\s?(\\p{Sc}|(${CURRENCY})(?![\\p{L}]))|(?<![\\p{L}])(${CURRENCY})\\s?\\d)`,
  'iu',
);
/** “$48.00”, “From Rs. 1,200”, “48,00 €”; not a sentence that mentions an amount. */
export const isPrice = (text: string): boolean =>
  PRICE.test(text) && text.replace(/[^\p{L}]/gu, '').length <= 12;

const WITHOUT_WORDS = /^[^\p{L}]*$/u;
const FILLER =
  /\b(lorem|ipsum|dolor sit)\b|^(heading|title|subtitle|sub ?heading|label|text|body text|button( text)?|placeholder)$|^(product|collection|article|blog ?post|post|page|item|card|section|category) (title|name|heading|description|text|label)$/iu;

/** Text that stands in for the store's own: numbers, prices, dates, placeholders. */
export const standsIn = (text: string): boolean =>
  WITHOUT_WORDS.test(text) || isPrice(text) || FILLER.test(text.trim());

/** Often left small in titles. */
const SMALL_WORDS: ReadonlySet<string> = new Set(
  'a an and as at but by for from in into nor of on or over per the to up via vs with'.split(' '),
);

export type LetterCase = 'UPPERCASE' | 'lowercase' | 'Title Case' | 'Sentence case';

export function letterCaseOf(text: string): LetterCase {
  if (text === text.toUpperCase()) {
    return 'UPPERCASE';
  }
  if (text === text.toLowerCase()) {
    return 'lowercase';
  }
  const [, ...others] = (text.match(/\p{L}[\p{L}\p{N}'’]*/gu) ?? []).filter(
    (word) => !SMALL_WORDS.has(word),
  );
  return others.length > 0 && others.every((word) => /^\p{Lu}/u.test(word))
    ? 'Title Case'
    : 'Sentence case';
}

/** Words around a change that tell where in a text it is. */
const CONTEXT_WORDS = 3;

/** The part of two nearly equal texts that differs, with a few words around it. */
export function changedWords(a: string, b: string): [a: string, b: string] {
  const [before, after] = [a.split(' '), b.split(' ')];
  let start = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) {
    start += 1;
  }
  let end = 0;
  while (
    end < Math.min(before.length, after.length) - start &&
    before.at(-1 - end) === after.at(-1 - end)
  ) {
    end += 1;
  }
  const from = Math.max(0, start - CONTEXT_WORDS);
  const kept = Math.max(0, end - CONTEXT_WORDS);
  const part = (words: readonly string[]) =>
    `${from > 0 ? '…' : ''}${words.slice(from, words.length - kept).join(' ')}${kept > 0 ? '…' : ''}`;
  return [part(before), part(after)];
}
