import type { Locator, Page } from 'playwright-core';
import { amountsIn, currencyDecimals } from './money.js';
import { PAGE_FETCH_MS, waitForQuietNetwork } from './stabilize.js';
import {
  type Ctx,
  inSessionSteps,
  type Outcome,
  open,
  type RecordStep,
  skipped,
} from './ux-session.js';
import type { UxTestResult } from './ux-types.js';

/**
 * Collection journeys (P9-03), on the sampled collection with the most products: a storefront
 * filter (Shopify's filtering, set up in Search & Discovery) shows only matching products,
 * sorting by price puts them in price order, and the products beyond the first page can be
 * reached. Judged by the platform's own product data, never by the clicks.
 */

const PRODUCT_LINK = 'a[href*="/products/"]';
const PRICE = '[class*="price" i], [data-price], product-price';
const FILTER_MARK = 'data-qa-filter';
const SORT_MARK = 'data-qa-sort';
const LABEL_MARK = 'data-qa-label';
const SORT_VALUE = 'price-ascending';
/** Product pages checked against a filter, at most (each is one small JSON request). */
const MAX_CHECKED_PRODUCTS = 12;
const MAX_COLLECTION_CANDIDATES = 4;
/** Filters whose meaning the product JSON can confirm, most telling first. */
const FILTER_KINDS = [
  /^filter\.v\.availability$/,
  /^filter\.p\.product_type$/,
  /^filter\.p\.vendor$/,
  /^filter\.v\.option\./,
  /^filter\.p\.tag$/,
];

/** One product card in the collection grid, as shown. */
export interface CollectionCard {
  handle: string;
  title: string;
  /** Price texts on the card (sale and regular, ranges). */
  prices: string[];
  soldOut: boolean;
}

/** The product cards in page order (one per product) and how many products show twice. */
async function readCards(page: Page): Promise<{ cards: CollectionCard[]; repeated: number }> {
  return page.evaluate(
    ({ linkSelector, priceSelector }) => {
      const root = document.querySelector('main') ?? document.body;
      const handleOf = (link: HTMLAnchorElement) =>
        link.pathname.split('/products/')[1]?.split('/')[0] ?? '';
      const linksIn = (element: Element) =>
        [...element.querySelectorAll<HTMLAnchorElement>(linkSelector)].filter(
          (link) => handleOf(link) !== '',
        );
      const cards: CollectionCard[] = [];
      const seen = new Map<string, Element>();
      let repeated = 0;
      for (const link of linksIn(root)) {
        const handle = handleOf(link);
        // The card: the largest ancestor that links to this product only.
        let card: Element = link;
        while (
          card.parentElement &&
          card.parentElement !== root &&
          new Set(linksIn(card.parentElement).map(handleOf)).size === 1
        ) {
          card = card.parentElement;
        }
        if (card.checkVisibility && !card.checkVisibility()) {
          continue;
        }
        const known = seen.get(handle);
        if (known) {
          if (!known.contains(card) && !card.contains(known)) {
            repeated += 1;
          }
          continue;
        }
        seen.set(handle, card);
        const clean = (element: Element) => (element.textContent ?? '').replace(/\s+/g, ' ').trim();
        const heading = card.querySelector('h2, h3, h4, [class*="title" i]');
        cards.push({
          handle,
          title: (heading ? clean(heading) : clean(link)).slice(0, 120) || handle,
          prices: [
            ...new Set(
              [...card.querySelectorAll(priceSelector)]
                .map(clean)
                .filter((text) => /\d/.test(text)),
            ),
          ].slice(0, 6),
          soldOut: /sold out|out of stock/i.test(card.textContent ?? ''),
        });
      }
      return { cards, repeated };
    },
    { linkSelector: PRODUCT_LINK, priceSelector: PRICE },
  );
}

/** The visitor's currency, as Shopify themes expose it. */
const currencyOf = (page: Page): Promise<string | null> =>
  page
    .evaluate(() => {
      const shop = (window as { Shopify?: { currency?: { active?: unknown } } }).Shopify;
      return typeof shop?.currency?.active === 'string' ? shop.currency.active : null;
    })
    .catch(() => null);

/** The lowest amount on a card: the sale price, or the start of a “from” range. */
export function cardPrice(card: CollectionCard, decimals: number): number | null {
  const amounts = card.prices.flatMap((text) => amountsIn(text, decimals));
  return amounts.length > 0 ? Math.min(...amounts) : null;
}

/**
 * Whether the cards are in ascending price order: by each product's lowest variant price from the
 * platform when known (what Shopify sorts by; a card may show another variant's price), else by
 * the lowest amount on the card. Stores may list sold-out products last (Search & Discovery
 * offers it), so a sorted run followed by a sorted sold-out tail passes too.
 */
export function judgePriceOrder(
  cards: readonly CollectionCard[],
  currency: string | null,
  platform: ReadonlyMap<string, { priceMin: number | null; available: boolean } | null> = new Map(),
): Outcome {
  const decimals = currencyDecimals(currency);
  const priced = cards
    .map((card) => {
      const product = platform.get(card.handle);
      return {
        card: product ? { ...card, soldOut: !product.available } : card,
        price:
          product?.priceMin !== null && product?.priceMin !== undefined
            ? product.priceMin / 100
            : cardPrice(card, decimals),
      };
    })
    .filter((entry): entry is { card: CollectionCard; price: number } => entry.price !== null);
  if (priced.length < 2) {
    return skipped('A collection with prices', 'Fewer than two products show a price');
  }
  const money = (amount: number) => `${amount.toFixed(decimals)}${currency ? ` ${currency}` : ''}`;
  const outOfOrder = (run: typeof priced) =>
    run.slice(1).flatMap((entry, index) => {
      const before = run[index];
      return before && entry.price < before.price - 0.005
        ? [
            `“${before.card.title}” (${money(before.price)}) is listed before “${entry.card.title}” (${money(entry.price)})`,
          ]
        : [];
    });
  let problems = outOfOrder(priced);
  const firstSoldOut = priced.findIndex((entry) => entry.card.soldOut);
  if (
    problems.length > 0 &&
    firstSoldOut > 0 &&
    priced.slice(firstSoldOut).every((entry) => entry.card.soldOut)
  ) {
    problems = [
      ...outOfOrder(priced.slice(0, firstSoldOut)),
      ...outOfOrder(priced.slice(firstSoldOut)),
    ];
  }
  return {
    status: problems.length === 0 ? 'PASSED' : 'FAILED',
    preconditions: `${priced.length} products with a price on the first page`,
    pageUrl: null,
    target: 'Sort by “Price, low to high”',
    action: 'Sort the collection by price, low to high',
    expected: 'Every product costs at least as much as the one before it',
    actual:
      problems.length === 0
        ? `${priced.length} products in price order`
        : `${problems.length} products out of order`,
    failureReason: problems.length === 0 ? null : 'Sorting by price doesn’t order the products',
    details: problems,
  };
}

/** What the product JSON (`/products/<handle>.js`) says about a product, for filter checks. */
export interface ProductFacts {
  title: string;
  vendor: string;
  type: string;
  tags: string[];
  available: boolean;
  options: string[];
  variants: { options: string[]; available: boolean }[];
  /** The lowest variant price in minor units (Shopify's price sort uses it), or null. */
  priceMin: number | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export function parseProductFacts(value: unknown): ProductFacts | null {
  if (!isRecord(value) || !Array.isArray(value.variants)) {
    return null;
  }
  const variants = value.variants.filter(isRecord).map((variant) => ({
    options: strings(variant.options),
    available: variant.available === true,
    price: typeof variant.price === 'number' ? variant.price : null,
  }));
  const prices = variants.flatMap((variant) => (variant.price === null ? [] : [variant.price]));
  return {
    title: typeof value.title === 'string' ? value.title : '',
    vendor: typeof value.vendor === 'string' ? value.vendor : '',
    type: typeof value.type === 'string' ? value.type : '',
    tags:
      typeof value.tags === 'string'
        ? value.tags.split(',').map((tag) => tag.trim())
        : strings(value.tags),
    available: value.available === true || variants.some((variant) => variant.available),
    options: Array.isArray(value.options)
      ? value.options.map((option) =>
          typeof option === 'string'
            ? option
            : isRecord(option) && typeof option.name === 'string'
              ? option.name
              : '',
        )
      : [],
    variants: variants.map(({ options, available }) => ({ options, available })),
    priceMin:
      typeof value.price_min === 'number'
        ? value.price_min
        : prices.length > 0
          ? Math.min(...prices)
          : null,
  };
}

const same = (a: string, b: string) =>
  a
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ') ===
  b
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');

/**
 * Whether a product meets a storefront filter (its URL parameter and value); null when the
 * product data can't tell (price ranges, metafields).
 */
export function matchesFilter(product: ProductFacts, name: string, value: string): boolean | null {
  if (name === 'filter.v.availability') {
    return value === '1'
      ? product.available
      : product.variants.some((variant) => !variant.available);
  }
  if (name === 'filter.p.vendor') {
    return same(product.vendor, value);
  }
  if (name === 'filter.p.product_type') {
    return same(product.type, value);
  }
  if (name === 'filter.p.tag') {
    return product.tags.some((tag) => same(tag, value));
  }
  if (name.startsWith('filter.v.option.')) {
    const option = name.slice('filter.v.option.'.length);
    const index = product.options.findIndex((candidate) => same(candidate, option));
    return product.variants.some((variant) =>
      index >= 0
        ? same(variant.options[index] ?? '', value)
        : variant.options.some((choice) => same(choice, value)),
    );
  }
  return null;
}

/** A filter the page offers: its parameter, value, label and (when shown) product count. */
export interface FilterChoice {
  index: number;
  name: string;
  value: string;
  label: string;
  count: number | null;
}

/** Marks the page's filter checkboxes and says what each one is. */
function filterChoices(page: Page): Promise<FilterChoice[]> {
  return page.evaluate(
    ({ mark }) =>
      [...document.querySelectorAll<HTMLInputElement>('input[name^="filter."]')]
        .filter((input) => (input.type === 'checkbox' || input.type === 'radio') && !input.disabled)
        .map((input, index) => {
          input.setAttribute(mark, String(index));
          const label =
            (input.labels?.[0] ?? input.closest('label') ?? input.parentElement)?.textContent
              ?.replace(/\s+/g, ' ')
              .trim()
              .slice(0, 80) ?? '';
          const count = /\((\d+)\)\s*$/.exec(label)?.[1];
          return {
            index,
            name: input.name,
            value: input.value,
            label: label.replace(/\s*\(\d+\)\s*$/, '') || input.value,
            count: count ? Number(count) : null,
          };
        }),
    { mark: FILTER_MARK },
  );
}

/** Picks the filter to try: one the product data can confirm, narrowing the list when known. */
export function chooseFilter(choices: readonly FilterChoice[], total: number): FilterChoice | null {
  const kind = (choice: FilterChoice) =>
    FILTER_KINDS.findIndex((pattern) => pattern.test(choice.name));
  const usable = choices.filter(
    (choice) =>
      kind(choice) >= 0 &&
      !(choice.name === 'filter.v.availability' && choice.value !== '1') &&
      choice.count !== 0,
  );
  const narrows = (choice: FilterChoice) =>
    choice.count !== null && choice.count > 0 && choice.count < total ? 0 : 1;
  return (
    [...usable].sort(
      (a, b) => narrows(a) - narrows(b) || kind(a) - kind(b) || a.index - b.index,
    )[0] ?? null
  );
}

/** How long one click on a filter or sort control may wait for the element. */
const CLICK_MS = 3_000;

/**
 * Chooses an option like a shopper: opens the dropdown or accordion it is folded into, then
 * clicks its label (`for=` or wrapping). When that doesn't tick the input (custom controls), the
 * input itself is clicked in the page.
 */
async function choose(input: Locator): Promise<void> {
  const labelled = await input.evaluate((element, mark) => {
    const label = (element as HTMLInputElement).labels?.[0] ?? element.closest('label');
    label?.setAttribute(mark, '');
    return Boolean(label);
  }, LABEL_MARK);
  const target = labelled ? input.page().locator(`[${LABEL_MARK}]`).first() : input;
  if (!(await target.isVisible())) {
    const summary = input.locator('xpath=ancestor::details[1]/summary').first();
    if (await summary.isVisible().catch(() => false)) {
      await summary.click({ timeout: CLICK_MS }).catch(() => undefined);
      await target.waitFor({ state: 'visible', timeout: CLICK_MS }).catch(() => undefined);
    }
  }
  if (await target.isVisible()) {
    await target.click({ timeout: CLICK_MS }).catch(() => undefined);
  }
  // A theme that navigates on change has left the page: the click did its work.
  if (!(await input.isChecked({ timeout: 1_000 }).catch(() => true))) {
    await input.evaluate((element) => (element as HTMLInputElement).click()).catch(() => undefined);
  }
}

const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((handle, index) => handle === b[index]);

/**
 * Waits (bounded) for the product grid to change after a filter or sort: themes update the
 * address first and fetch the new grid after. Unchanged when the choice changed nothing.
 */
async function gridChanges(page: Page, before: readonly string[]): Promise<boolean> {
  for (let wait = 0; wait < 30; wait += 1) {
    const now = await readCards(page)
      .then(({ cards }) => handlesOf(cards))
      .catch(() => null);
    if (now && !sameOrder(now, before)) {
      await waitForQuietNetwork(page, 400, 5_000);
      return true;
    }
    await page.waitForTimeout(200);
  }
  await waitForQuietNetwork(page, 400, 5_000);
  return false;
}

const carries = (url: string, name: string, value: string) =>
  new URL(url).searchParams.getAll(name).includes(value);

/**
 * Applies a filter or sort with the theme's control; when the control doesn't respond, through
 * the page address, which is what the control sends (Shopify's filters and sorting are URL
 * parameters). Says which way it went.
 */
async function applyChoice(
  ctx: Ctx,
  page: Page,
  act: () => Promise<void>,
  param: { name: string; value: string; replace: boolean },
  before: readonly string[],
): Promise<'control' | 'address'> {
  await act();
  if ((await gridChanges(page, before)) || carries(page.url(), param.name, param.value)) {
    return 'control';
  }
  const target = new URL(page.url());
  if (param.replace) {
    target.searchParams.set(param.name, param.value);
  } else {
    target.searchParams.append(param.name, param.value);
  }
  target.searchParams.delete('page');
  await open(ctx, page, target.href);
  return 'address';
}

/** The note on a result applied through the address instead of the theme's control. */
const viaAddress = (what: string) =>
  ` (through the page address: the ${what} control didn’t respond to a click)`;

/** Product data read in this session: the steps look at much the same products. */
type KnownProducts = Map<string, ProductFacts | null>;

/** Product facts for the cards (in parallel, at most `MAX_CHECKED_PRODUCTS`). */
async function productFacts(
  page: Page,
  handles: readonly string[],
  known: KnownProducts,
): Promise<KnownProducts> {
  const missing = handles.slice(0, MAX_CHECKED_PRODUCTS).filter((handle) => !known.has(handle));
  if (missing.length > 0) {
    const raw: unknown[] = await page.evaluate(
      ({ list, timeoutMs }) =>
        Promise.all(
          list.map((handle) =>
            fetch(`/products/${handle}.js`, { signal: AbortSignal.timeout(timeoutMs) })
              .then((response) => (response.ok ? response.json() : null))
              .catch(() => null),
          ),
        ),
      { list: missing, timeoutMs: PAGE_FETCH_MS },
    );
    for (const [index, handle] of missing.entries()) {
      known.set(handle, parseProductFacts(raw[index]));
    }
  }
  return known;
}

/** The filter step: apply one filter, then check every product shown against the product data. */
async function filterStep(
  ctx: Ctx,
  page: Page,
  total: number,
  before: readonly CollectionCard[],
  known: KnownProducts,
): Promise<Outcome> {
  const choice = chooseFilter(await filterChoices(page), total);
  if (!choice) {
    return skipped(
      'A collection page',
      'No filter the product data can confirm (availability, type, vendor, option or tag)',
    );
  }
  const via = await applyChoice(
    ctx,
    page,
    async () => {
      await choose(page.locator(`[${FILTER_MARK}="${choice.index}"]`));
      // Filters that wait for “Apply”.
      const apply = page
        .locator(`form:has([${FILTER_MARK}="${choice.index}"])`)
        .getByRole('button', { name: /apply|show results|view results/i })
        .first();
      if (await apply.isVisible().catch(() => false)) {
        await apply.click({ timeout: CLICK_MS }).catch(() => undefined);
      }
    },
    { name: choice.name, value: choice.value, replace: false },
    handlesOf(before),
  );
  const { cards } = await readCards(page);
  const facts = await productFacts(page, handlesOf(cards), known);
  const wrong = cards.flatMap((card) => {
    const product = facts.get(card.handle);
    return product && matchesFilter(product, choice.name, choice.value) === false
      ? [`“${product.title || card.title}” doesn’t match “${choice.label}”`]
      : [];
  });
  const unchanged = sameOrder(handlesOf(cards), handlesOf(before));
  const narrowExpected = choice.count !== null && choice.count < total;
  const problems = [
    ...wrong,
    ...(cards.length === 0 ? [`No products shown although ${choice.count ?? 'some'} match`] : []),
    ...(unchanged && narrowExpected
      ? [
          `Filtering by “${choice.label}” changed nothing (${choice.count} of ${total} products match)`,
        ]
      : []),
  ];
  return {
    status: problems.length === 0 ? 'PASSED' : 'FAILED',
    preconditions: `${total} products in the collection`,
    pageUrl: page.url(),
    target: `${choice.name}=${choice.value}`,
    action: `Filter by “${choice.label}”${via === 'address' ? viaAddress('filter') : ''}`,
    expected: 'Only products that match the filter are shown',
    actual:
      problems.length === 0
        ? `${cards.length} products shown, all match (checked ${Math.min(cards.length, MAX_CHECKED_PRODUCTS)})`
        : `${problems.length} problem${problems.length === 1 ? '' : 's'}`,
    failureReason: problems.length === 0 ? null : 'The filter shows products that don’t match it',
    details: problems,
  };
}

/** The sort step: choose “Price, low to high” like a shopper, then check the order. */
async function sortStep(
  ctx: Ctx,
  page: Page,
  before: readonly CollectionCard[],
  known: KnownProducts,
): Promise<Outcome> {
  const control = await page.evaluate(
    ({ mark, value }) => {
      const select = [
        ...document.querySelectorAll<HTMLSelectElement>('select[name="sort_by"]'),
      ].find(
        (element) =>
          [...element.options].some((option) => option.value === value) &&
          (element.checkVisibility ? element.checkVisibility() : true),
      );
      if (select) {
        select.setAttribute(mark, '');
        return 'select';
      }
      const radio = document.querySelector(`input[name="sort_by"][value="${value}"]`);
      if (radio) {
        radio.setAttribute(mark, '');
        return 'radio';
      }
      const link = document.querySelector(`a[href*="sort_by=${value}"]`);
      if (link) {
        link.setAttribute(mark, '');
        return 'link';
      }
      return null;
    },
    { mark: SORT_MARK, value: SORT_VALUE },
  );
  if (!control) {
    return skipped('A collection page', 'No “Price, low to high” sort on the collection page');
  }
  const marked = page.locator(`[${SORT_MARK}]`).first();
  const via = await applyChoice(
    ctx,
    page,
    async () => {
      if (control === 'select') {
        await marked.selectOption(SORT_VALUE, { timeout: CLICK_MS }).catch(() => undefined);
      } else if (control === 'link') {
        await marked.click({ timeout: CLICK_MS }).catch(() => undefined);
      } else {
        await choose(marked);
      }
    },
    { name: 'sort_by', value: SORT_VALUE, replace: true },
    handlesOf(before),
  );
  // Judged by each product's lowest variant price, which Shopify sorts by: a card may show
  // another variant's price.
  const { cards } = await readCards(page);
  const shown = cards.slice(0, MAX_CHECKED_PRODUCTS);
  const facts = await productFacts(page, handlesOf(shown), known);
  const outcome = judgePriceOrder(shown, await currencyOf(page), facts);
  return {
    ...outcome,
    pageUrl: page.url(),
    action: `${outcome.action}${via === 'address' ? viaAddress('sort') : ''}`,
  };
}

/** Handles of products on the page, in order. */
const handlesOf = (cards: readonly CollectionCard[]) => cards.map((card) => card.handle);

/**
 * The pagination step: products beyond the first page are reachable — a next page, a “Load more”
 * button or infinite scroll — and none repeats.
 */
async function paginationStep(
  ctx: Ctx,
  page: Page,
  first: readonly CollectionCard[],
  total: number,
): Promise<Outcome> {
  const shown = new Set(handlesOf(first));
  if (shown.size >= total) {
    return skipped('A collection page', `All ${total} products fit on the first page`);
  }
  const base = {
    preconditions: `${total} products in the collection, ${shown.size} on the first page`,
    pageUrl: page.url(),
    expected: 'More products, none repeated from the first page',
  };
  const judge = (
    how: string,
    target: string,
    cards: readonly CollectionCard[],
    repeated: number,
  ): Outcome => {
    const fresh = cards.filter((card) => !shown.has(card.handle));
    const repeats = how === 'next page' ? cards.filter((card) => shown.has(card.handle)) : [];
    const problems = [
      ...(fresh.length === 0 ? [`The ${how} showed no new products`] : []),
      ...repeats.map((card) => `“${card.title}” is on the first page too`),
      ...(repeated > 0 ? [`${repeated} products show twice`] : []),
    ];
    return {
      ...base,
      status: problems.length === 0 ? 'PASSED' : 'FAILED',
      target,
      action: `Go beyond the first page (${how})`,
      actual:
        problems.length === 0
          ? `The ${how} added ${fresh.length} products`
          : `${problems.length} problem${problems.length === 1 ? '' : 's'}`,
      failureReason:
        problems.length === 0
          ? null
          : 'The next products of the collection can’t be reached properly',
      details: problems.slice(0, 20),
    };
  };
  const next = await page.evaluate(() => {
    const link =
      document.querySelector<HTMLAnchorElement>('a[rel="next"]') ??
      document.querySelector<HTMLLinkElement>('link[rel="next"]') ??
      [...document.querySelectorAll<HTMLAnchorElement>('main a[href*="page=2"]')][0];
    return link?.href ?? null;
  });
  if (next) {
    await open(ctx, page, next);
    const { cards, repeated } = await readCards(page);
    return { ...judge('next page', 'a[rel="next"]', cards, repeated), pageUrl: next };
  }
  const more = page.getByRole('button', { name: /load more|show more|view more/i }).first();
  if (await more.isVisible().catch(() => false)) {
    await more.click();
    await waitForQuietNetwork(page, 400, 10_000);
    const { cards, repeated } = await readCards(page);
    return judge('“Load more” button', 'button “Load more”', cards, repeated);
  }
  for (let scroll = 0; scroll < 3; scroll += 1) {
    await page.mouse.wheel(0, 20_000);
    await waitForQuietNetwork(page, 400, 5_000);
  }
  const { cards, repeated } = await readCards(page);
  if (cards.length > first.length) {
    return judge('infinite scroll', 'Scrolling to the end', cards, repeated);
  }
  return {
    ...base,
    status: 'FAILED',
    target: 'Pagination, “Load more” or infinite scroll',
    action: 'Look for a way past the first page',
    actual: `Only ${shown.size} of ${total} products can be reached`,
    failureReason: 'Shoppers can’t reach the rest of the collection',
    details: [],
  };
}

/** Collection candidates: the sampled collection pages, then the “all products” collection. */
function candidates(ctx: Ctx): string[] {
  const urls = [
    ...ctx.plan.pages.filter((page) => page.pageType === 'COLLECTION').map((page) => page.url),
    `${ctx.plan.origin}/collections/all`,
  ].map((url) => {
    const clean = new URL(url);
    clean.search = '';
    clean.hash = '';
    return clean.href;
  });
  return [...new Set(urls)].slice(0, MAX_COLLECTION_CANDIDATES);
}

/** How many products each collection holds, from the platform (`products.json`). */
function collectionSizes(page: Page, urls: readonly string[]): Promise<number[]> {
  return page.evaluate(
    ({ list, timeoutMs }) =>
      Promise.all(
        list.map((url) =>
          fetch(`${new URL(url).pathname.replace(/\/$/, '')}/products.json?limit=250`, {
            signal: AbortSignal.timeout(timeoutMs),
          })
            .then((response) => (response.ok ? response.json() : null))
            .then((body: unknown) =>
              typeof body === 'object' &&
              body !== null &&
              Array.isArray((body as { products?: unknown }).products)
                ? (body as { products: unknown[] }).products.length
                : 0,
            )
            .catch(() => 0),
        ),
      ),
    { list: urls, timeoutMs: PAGE_FETCH_MS },
  );
}

export const COLLECTION_STEPS = [
  { testId: 'collection.filter', name: 'Filters show only matching products' },
  { testId: 'collection.sort', name: 'Price sort puts products in price order' },
  { testId: 'collection.pagination', name: 'Every product of the collection can be reached' },
] as const;

async function recordAll(record: RecordStep, outcome: Outcome): Promise<void> {
  for (const step of COLLECTION_STEPS) {
    await record(step.testId, outcome);
  }
}

/** The collection journeys, in one session on the largest sampled collection. */
export function collectionJourneys(ctx: Ctx): Promise<UxTestResult[]> {
  return inSessionSteps(ctx, ctx.plan.desktop, COLLECTION_STEPS, async ({ page }, record) => {
    const urls = candidates(ctx);
    const [start] = urls;
    if (!start) {
      await recordAll(record, skipped('A collection page', 'No collection page was sampled'));
      return;
    }
    await open(ctx, page, start);
    const sizes = await collectionSizes(page, urls);
    const largest = Math.max(...sizes);
    const url = urls[sizes.indexOf(largest)] ?? start;
    if (largest < 2) {
      await recordAll(
        record,
        skipped(
          'A collection with products',
          `The sampled collections hold ${largest} products at most`,
        ),
      );
      return;
    }
    if (url !== page.url()) {
      await open(ctx, page, url);
    }
    const { cards: first } = await readCards(page);
    const known: KnownProducts = new Map();
    await record('collection.pagination', await paginationStep(ctx, page, first, largest));
    await open(ctx, page, url);
    await record('collection.sort', await sortStep(ctx, page, first, known));
    await open(ctx, page, url);
    await record('collection.filter', await filterStep(ctx, page, largest, first, known));
  });
}
