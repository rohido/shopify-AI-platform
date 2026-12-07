import { hexDistance, simhash, wordsOf } from '@qa/core';
import { groupBy, linkedGroups, shortHash } from '../../rules/helpers.js';
import type { Finding } from '../../types.js';
import { defineRule } from '../../types.js';
import { liveProducts, spellingKey, valueKey } from '../helpers.js';
import type { AuditProduct, StoreAuditInput } from '../types.js';
import { measuresIn } from '../units.js';

/**
 * Products that look alike and titles named inconsistently (P8-05, PRD §6.3 E). Identical titles,
 * descriptions, SKUs and barcodes are the Phase 4 duplicate rules; these catch what those can't.
 */

const product = { module: 'CONTENT', category: 'PRODUCT_DATA' } as const;

// ---------- description fingerprints ----------

/** Descriptions this long or longer carry enough text for a fingerprint (P7-03). */
const MIN_DESCRIPTION_WORDS = 30;
/**
 * Nearly the same copy: at most this many of 64 bits differ. One changed word flips up to ~13 bits
 * of a 40–60 word description (measured for P8-05); unrelated copy differs in 24+ (P7-03).
 */
const SAME_COPY_BITS = 16;
/** Clearly different copy: products about different things. */
const DIFFERENT_COPY_BITS = 24;

interface Copy {
  text: string;
  hash: string | null;
}

const copies = new WeakMap<AuditProduct, Copy>();
function copyOf(item: AuditProduct): Copy {
  let copy = copies.get(item);
  if (!copy) {
    const words = wordsOf(item.description.text);
    copy = {
      text: words.join(' '),
      hash: words.length >= MIN_DESCRIPTION_WORDS ? simhash(words) : null,
    };
    copies.set(item, copy);
  }
  return copy;
}

/** The same description, give or take a few words (short ones must match exactly). */
function sameCopy(a: AuditProduct, b: AuditProduct): boolean {
  const [x, y] = [copyOf(a), copyOf(b)];
  return x.hash !== null && y.hash !== null
    ? hexDistance(x.hash, y.hash) <= SAME_COPY_BITS
    : x.text === y.text;
}

/** Both have real descriptions and they're about different things. */
function differentCopy(a: AuditProduct, b: AuditProduct): boolean {
  const [x, y] = [copyOf(a), copyOf(b)];
  return x.hash !== null && y.hash !== null && hexDistance(x.hash, y.hash) > DIFFERENT_COPY_BITS;
}

/** Words that mark a copy, not a product: Shopify's “Copy of …” (also in a few admin languages). */
const COPY_WORDS = new Set(['copy', 'duplicate', 'of', 'kopie', 'von', 'copie', 'copia', 'de']);

const productsTable = (items: readonly AuditProduct[]) => ({
  kind: 'table' as const,
  label: 'Products',
  columns: ['Product', 'Handle', 'Description words'],
  rows: items.map((item) => [item.title, item.handle, String(item.description.wordCount)]),
});

// ---------- one product split into several ----------

export interface TitleSplit {
  base: string;
  suffix: string;
}

/** "Shampoo 500 ml" → base "Shampoo", suffix "500 ml". */
function splitBySize(title: string): TitleSplit | null {
  const measures = measuresIn(title);
  if (measures.length === 0) {
    return null;
  }
  let base = '';
  let from = 0;
  for (const measure of measures) {
    base += `${title.slice(from, measure.start)} `;
    from = measure.end;
  }
  base = `${base}${title.slice(from)}`
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:|/–—-]+|[\s,;:|/–—-]+$/g, '');
  const suffix = measures.map((measure) => title.slice(measure.start, measure.end)).join(', ');
  return /\p{L}/u.test(base) ? { base, suffix } : null;
}

/**
 * "Linen Shirt – Blue" → base "Linen Shirt", suffix "Blue"; also "Gift Card (50 USD)" and
 * "Shampoo 500 ml". The suffix is what an option would hold, so it can't be longer than the name.
 */
export function splitTitle(title: string): TitleSplit | null {
  const bracket = /^(.*\S)\s*\(([^()]+)\)\s*$/.exec(title);
  const parts = title.split(/\s+[-–—|/]\s+/);
  let split: TitleSplit | null;
  if (bracket?.[1] && bracket[2]) {
    split = { base: bracket[1].trim(), suffix: bracket[2].trim() };
  } else if (parts.length > 1) {
    const suffix = parts.pop()?.trim() ?? '';
    const base = parts.join(' – ').trim();
    // "Acme – Linen Shirt" is a prefix, not an option; a size may still follow the name.
    split = wordsOf(suffix).length > wordsOf(base).length ? splitBySize(title) : { base, suffix };
  } else {
    split = splitBySize(title);
  }
  if (!split?.base || !split.suffix) {
    return null;
  }
  // "Linen Shirt – Copy" is a copy, not an option.
  return wordsOf(split.suffix).every((word) => COPY_WORDS.has(word)) ? null : split;
}

/** Same vendor, type and base title — unless the base is just the vendor's name. */
function splitKey(item: AuditProduct): string | null {
  const split = splitTitle(item.title);
  if (!split) {
    return null;
  }
  const vendor = spellingKey(item.vendor ?? '');
  if (vendor !== '' && vendor.startsWith(spellingKey(split.base))) {
    return null;
  }
  return `${valueKey(item.vendor ?? '')}|${valueKey(item.productType ?? '')}|${valueKey(split.base)}`;
}

export const productsSplitIntoVariants = defineRule<StoreAuditInput>({
  ...product,
  id: 'content.product.split_variants',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'GROUP',
  confidence: 0.7,
  title: 'Products that could be variants of one product',
  description:
    'These products share vendor, type and title and differ only in what follows a dash, in brackets or in a size (a colour, size or amount) — usually one product split into several. Shoppers can’t switch options on one page, and reviews, stock and search ranking are spread across listings.',
  recommendation:
    'Combine them into one product with options (or link them as a combined listing) and redirect the old URLs.',
  evaluate(input) {
    const keyed = liveProducts(input).flatMap((item) => {
      const key = splitKey(item);
      return key ? [{ item, key }] : [];
    });
    const buckets = groupBy(keyed, (entry) => entry.key);
    const findings = [...buckets].flatMap(([key, entries]): Finding[] => {
      const suffix = (item: AuditProduct) => valueKey(splitTitle(item.title)?.suffix ?? '');
      // Products whose descriptions are about different things aren't one product.
      const items = linkedGroups(
        entries.map((entry) => entry.item),
        (a, b) => suffix(a) !== suffix(b) && !differentCopy(a, b),
      ).flat();
      if (items.length < 2) {
        return [];
      }
      const base = splitTitle(items[0]?.title ?? '')?.base ?? '';
      return [
        {
          entityKey: `split-variants:${shortHash(key)}`,
          detail: `${items.length} products named “${base} …”`,
          evidence: [
            {
              kind: 'table',
              label: 'Products',
              columns: ['Product', 'Differs by', 'Variants'],
              rows: items.map((item) => [
                item.title,
                splitTitle(item.title)?.suffix ?? '',
                String(item.variants.length),
              ]),
            },
          ],
        },
      ];
    });
    return {
      applicable: buckets.size,
      checked: [...buckets.keys()].map((key) => `split-variants:${shortHash(key)}`),
      findings,
    };
  },
});

// ---------- the same product listed twice ----------

/** Title words in any order, without copy markers or plural “s”: “Copy of Linen Shirts” ≈ “linen shirt”. */
export function nameKey(title: string): string {
  const words = wordsOf(title)
    .filter((word) => !COPY_WORDS.has(word))
    .map((word) => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word));
  return [...new Set(words)].sort().join(' ');
}

export const productsNearDuplicate = defineRule<StoreAuditInput>({
  ...product,
  id: 'content.product.near_duplicate',
  severity: 'LOW',
  findingType: 'WARNING',
  scope: 'GROUP',
  confidence: 0.8,
  title: 'Products that look like duplicates',
  description:
    'These products have the same name written differently (word order, punctuation, “Copy of …”) and nearly the same description — usually one item listed twice, which splits reviews, stock and search ranking, and confuses shoppers.',
  recommendation: 'Keep one listing and redirect the other, or make each one clearly different.',
  evaluate(input) {
    const named = liveProducts(input).flatMap((item) => {
      const key = nameKey(item.title);
      return key ? [{ item, key }] : [];
    });
    const findings: Finding[] = [];
    for (const entries of groupBy(named, (entry) => entry.key).values()) {
      // Identical titles are the duplicate-title rule's.
      const groups = linkedGroups(
        entries.map((entry) => entry.item),
        (a, b) => valueKey(a.title) !== valueKey(b.title) && sameCopy(a, b),
      );
      for (const group of groups) {
        const anchor = group.map((item) => item.externalId).sort()[0] ?? '';
        findings.push({
          entityKey: `near-duplicate:${anchor}`,
          detail: `${group.length} products named “${group[0]?.title}” with nearly the same description`,
          evidence: [productsTable(group)],
        });
      }
    }
    return {
      applicable: named.length,
      // Any compared product could anchor a group: those no longer in one count as fixed.
      checked: named.map(({ item }) => `near-duplicate:${item.externalId}`),
      findings,
    };
  },
});

// ---------- one term, several spellings ----------

/** Terms of up to three title words, joined: “T-Shirt”, “T Shirt” and “Tshirt” are all “tshirt”. */
const MAX_TERM_WORDS = 3;
const TERM_KEY = /^\p{L}{4,}$/u;

interface TermForm {
  display: string;
  products: Set<string>;
}

/** term key → lowercase spelling → where it's used. */
function titleTerms(input: StoreAuditInput): Map<string, Map<string, TermForm>> {
  const terms = new Map<string, Map<string, TermForm>>();
  for (const item of liveProducts(input)) {
    const tokens = item.title
      .replace(/[‘’]/g, "'")
      .replace(/[‐‑]/g, '-')
      .split(/\s+/)
      .map((token) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
      .filter(Boolean);
    for (let size = 1; size <= MAX_TERM_WORDS; size += 1) {
      for (let at = 0; at + size <= tokens.length; at += 1) {
        const words = tokens.slice(at, at + size);
        const key = spellingKey(words.join(''));
        if (!TERM_KEY.test(key)) {
          continue;
        }
        const display = words.join(' ');
        const forms = terms.get(key) ?? new Map<string, TermForm>();
        const form = forms.get(display.toLowerCase()) ?? { display, products: new Set<string>() };
        form.products.add(item.externalId);
        forms.set(display.toLowerCase(), form);
        terms.set(key, forms);
      }
    }
  }
  return terms;
}

export const titleTermsInconsistent = defineRule<StoreAuditInput>({
  ...product,
  id: 'content.product.title_terms_inconsistent',
  severity: 'LOW',
  findingType: 'WARNING',
  scope: 'GROUP',
  title: 'Term written in different ways in product titles',
  description:
    'Product titles spell the same term in different ways (“T-Shirt”, “Tshirt”, “T Shirt”). Shoppers searching for one spelling can miss products with another, and collection pages look inconsistent.',
  recommendation: 'Pick one spelling and use it in every title.',
  evaluate(input) {
    const findings: Finding[] = [];
    const checked: string[] = [];
    for (const [key, forms] of titleTerms(input)) {
      // A term is a single word somewhere; word runs that never are ("organic shirt") aren't checked.
      const isTerm = [...forms.keys()].some((spelling) => !spelling.includes(' '));
      if (!isTerm && forms.size < 2) {
        continue;
      }
      const entityKey = `title-term:${shortHash(key)}`;
      checked.push(entityKey);
      if (forms.size < 2) {
        continue;
      }
      const ranked = [...forms.values()].sort((a, b) => b.products.size - a.products.size);
      findings.push({
        entityKey,
        title: `“${ranked[0]?.display}” is written ${forms.size} ways in product titles`,
        detail: ranked.map((form) => `“${form.display}”`).join(', '),
        evidence: [
          {
            kind: 'table',
            label: 'Spellings in use',
            columns: ['Spelling', 'Products'],
            rows: ranked.map((form) => [form.display, String(form.products.size)]),
          },
        ],
      });
    }
    return { applicable: checked.length, checked, findings };
  },
});

// ---------- capitalisation within a product type ----------

export type CaseStyle = 'UPPER' | 'LOWER' | 'TITLE' | 'SENTENCE';

const CASE_LABEL: Record<CaseStyle, string> = {
  UPPER: 'ALL CAPS',
  LOWER: 'all lowercase',
  TITLE: 'Title Case',
  SENTENCE: 'Sentence case',
};

/** Function words that stay lowercase in Title Case (“Shirt with Pocket”), in a few languages. */
const MINOR_WORDS = new Set(
  'and the for with from into onto over per via und mit für der die das von pour avec sur con por para del los las van het een voor'.split(
    ' ',
  ),
);

const startsUpper = (word: string): boolean => {
  const first = word.charAt(0);
  return first !== first.toLowerCase();
};

/** How a title is capitalised, or null when it can't tell (short, brand-cased or mixed). */
export function caseStyle(title: string): CaseStyle | null {
  const cased = [...title].filter((char) => char.toLowerCase() !== char.toUpperCase());
  if (cased.length < 4) {
    return null;
  }
  if (cased.every((char) => char === char.toUpperCase())) {
    return 'UPPER';
  }
  if (cased.every((char) => char === char.toLowerCase())) {
    return 'LOWER';
  }
  const words = title
    .split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+/u, ''))
    .filter(Boolean);
  const later = words
    .slice(1)
    .filter(
      (word) =>
        /^\p{L}/u.test(word) &&
        word.replace(/[^\p{L}]/gu, '').length >= 3 &&
        !MINOR_WORDS.has(word.toLowerCase()),
    );
  if (later.length === 0) {
    return null;
  }
  if (later.every(startsUpper)) {
    return 'TITLE';
  }
  return later.every((word) => !startsUpper(word)) && startsUpper(words[0] ?? '')
    ? 'SENTENCE'
    : null;
}

/** A type needs a few titles before “most of them” is a convention, and a clear majority. */
const MIN_STYLED_TITLES = 3;
const CONVENTION_SHARE = 0.6;

export const titleCaseInconsistent = defineRule<StoreAuditInput>({
  ...product,
  id: 'content.product.title_case_inconsistent',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'GROUP',
  confidence: 0.7,
  title: 'Products of one type capitalise titles differently',
  description:
    'Most products of this type follow one capitalisation style, but some titles use another (for example ALL CAPS next to Title Case) — often products imported from a supplier. Collection pages and search results look untidy.',
  recommendation: 'Rewrite the listed titles in the style the rest of the type uses.',
  evaluate(input) {
    const typed = liveProducts(input).filter((item) => valueKey(item.productType ?? '') !== '');
    const checked: string[] = [];
    const findings: Finding[] = [];
    for (const [typeKey, items] of groupBy(typed, (item) => valueKey(item.productType ?? ''))) {
      const styled = items.flatMap((item) => {
        const style = caseStyle(item.title);
        return style ? [{ item, style }] : [];
      });
      if (styled.length < MIN_STYLED_TITLES) {
        continue;
      }
      const entityKey = `title-case:${shortHash(typeKey)}`;
      checked.push(entityKey);
      const [convention, followers] = [...groupBy(styled, (entry) => entry.style)].sort(
        (a, b) => b[1].length - a[1].length,
      )[0] ?? ['', []];
      const deviants = styled.filter((entry) => entry.style !== convention);
      if (followers.length / styled.length < CONVENTION_SHARE || deviants.length === 0) {
        continue;
      }
      findings.push({
        entityKey,
        detail: `${items[0]?.productType}: ${deviants.length} of ${styled.length} titles differ from the usual ${CASE_LABEL[convention as CaseStyle]}`,
        evidence: [
          {
            kind: 'table',
            label: `Titles not in ${CASE_LABEL[convention as CaseStyle]}`,
            columns: ['Product', 'Style'],
            rows: deviants.map(({ item, style }) => [item.title, CASE_LABEL[style]]),
          },
        ],
      });
    }
    return { applicable: checked.length, checked, findings };
  },
});
