import type { Page } from 'playwright-core';
import { waitForQuietNetwork } from './stabilize.js';

/**
 * Variant matrix (P9-01): a shopper picks each variant on the product page; the page must then
 * show that variant's price, link (`?variant=`), stock state and photo. The reference is what the
 * platform itself serves for the product (`/products/<handle>.js`, in the session's market and
 * currency — a theme can't change it); the admin's values are kept alongside for the evidence.
 */

/** Admin truth for one variant (when the store is connected and synced in this audit). */
export interface AdminVariant {
  /** The storefront's numeric variant id. */
  id: number;
  title: string;
  /** Decimal string in the shop currency. */
  price: string;
  available: boolean;
}

export interface VariantProductPlan {
  /** Product page URL without a variant. */
  url: string;
  admin: { title: string; currency: string; variants: AdminVariant[] } | null;
}

export type VariantCheck = 'PASS' | 'FAIL' | 'NA';

export interface VariantRow {
  productUrl: string;
  product: string;
  variantId: number;
  variant: string;
  admin: { price: string; currency: string; available: boolean } | null;
  /** What the platform serves for the variant (the reference). */
  expected: { price: string; currency: string | null; available: boolean; image: string | null };
  /** What the page showed after the variant was picked; null when it couldn't be picked. */
  shown: {
    price: string | null;
    url: string;
    addToCart: 'ENABLED' | 'DISABLED';
    image: string | null;
  } | null;
  checks: {
    price: VariantCheck;
    url: VariantCheck;
    availability: VariantCheck;
    image: VariantCheck;
  };
  note: string | null;
}

export interface DeepLinkRow {
  productUrl: string;
  variantId: number;
  variant: string;
  /** The page opened with this variant selected. */
  preselected: boolean;
  price: VariantCheck;
}

export interface VariantMatrix {
  rows: VariantRow[];
  deepLinks: DeepLinkRow[];
  skipped: { productUrl: string; reason: string }[];
}

/** Bounds: a few products, a few variants each — enough to catch theme bugs, cheap on the store. */
export const MAX_VARIANT_PRODUCTS = 3;
const MAX_VARIANTS = 8;
const SELECTION_TIMEOUT_MS = 5_000;

interface StorefrontVariant {
  id: number;
  title: string;
  options: string[];
  /** In cents of the presentment currency. */
  price: number;
  available: boolean;
  image: string | null;
}

interface StorefrontProduct {
  title: string;
  options: string[];
  variants: StorefrontVariant[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Reads `/products/<handle>.js` (Shopify's product JSON), or null when it isn't one. */
export function parseProductJson(value: unknown): StorefrontProduct | null {
  if (!isRecord(value) || !Array.isArray(value.variants) || !Array.isArray(value.options)) {
    return null;
  }
  const options = value.options.map((option) =>
    typeof option === 'string' ? option : isRecord(option) ? String(option.name ?? '') : '',
  );
  const variants = value.variants.flatMap((entry): StorefrontVariant[] => {
    if (!isRecord(entry) || typeof entry.id !== 'number' || typeof entry.price !== 'number') {
      return [];
    }
    const image = isRecord(entry.featured_image) ? entry.featured_image.src : null;
    return [
      {
        id: entry.id,
        title: typeof entry.title === 'string' ? entry.title : String(entry.id),
        options: Array.isArray(entry.options) ? entry.options.map(String) : [],
        price: entry.price,
        available: entry.available === true,
        image: typeof image === 'string' ? image : null,
      },
    ];
  });
  return variants.length > 0
    ? { title: typeof value.title === 'string' ? value.title : '', options, variants }
    : null;
}

/** Amounts in a price text, read with the currency's decimals (“$1,299.00”, “1.299,00 €”, “₹1,29,999”). */
export function amountsIn(text: string, decimals = 2): number[] {
  return [...text.matchAll(/\d[\d.,  ' ]*\d|\d/g)].flatMap((match) => {
    const raw = match[0].replace(/[  ' ]/g, '');
    const lastDot = raw.lastIndexOf('.');
    const lastComma = raw.lastIndexOf(',');
    const last = Math.max(lastDot, lastComma);
    const fraction = last >= 0 ? raw.length - last - 1 : 0;
    // The last separator is the decimal one when the currency has decimals and it's followed by them.
    const decimal = last >= 0 && decimals > 0 && fraction === decimals;
    const whole = (decimal ? raw.slice(0, last) : raw).replace(/[.,]/g, '');
    const value = Number(decimal ? `${whole}.${raw.slice(last + 1)}` : whole);
    return Number.isFinite(value) ? [value] : [];
  });
}

/** Minor-unit digits of a currency (2 for USD, 0 for JPY, 3 for KWD). */
export function currencyDecimals(currency: string | null): number {
  if (!currency) {
    return 2;
  }
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

const fileBase = (url: string): string =>
  (url.split(/[?#]/)[0]?.split('/').pop() ?? '').replace(/\.[a-z0-9]+$/i, '').toLowerCase();

/** A size suffix themes and the CDN add to a file name: `-800`, `_800x`, `_800x600`. */
const SIZE_SUFFIX = /^[-_]\d{2,4}x?\d*$/;

/**
 * Whether the photo on show is the variant's: same file, allowing a size suffix the theme adds
 * (`name-800.png`, `name_800x.jpg`) and any query (`?width=800`).
 */
export function sameImage(shown: string | null, expected: string | null): boolean {
  if (!shown || !expected) {
    return false;
  }
  const want = fileBase(expected);
  const have = fileBase(shown);
  return (
    want !== '' &&
    (have === want || (have.startsWith(want) && SIZE_SUFFIX.test(have.slice(want.length))))
  );
}

/** A value inside a CSS attribute selector (`[value="…"]`). */
const attributeValue = (value: string): string => value.replace(/["\\]/g, '\\$&');

/** Variants worth picking: the first, sold-out ones, other photos and prices, then the rest. */
function pickTargets(variants: readonly StorefrontVariant[]): StorefrontVariant[] {
  const [first, ...rest] = variants;
  if (!first) {
    return [];
  }
  const chosen = new Map<number, StorefrontVariant>([[first.id, first]]);
  const add = (list: readonly StorefrontVariant[]) => {
    for (const variant of list) {
      if (chosen.size >= MAX_VARIANTS) {
        return;
      }
      chosen.set(variant.id, variant);
    }
  };
  add(rest.filter((variant) => !variant.available).slice(0, 2));
  add(rest.filter((variant) => variant.image !== first.image));
  add(rest.filter((variant) => variant.price !== first.price));
  add(rest);
  return variants.filter((variant) => chosen.has(variant.id));
}

const SCOPE = 'data-qa-variant-scope';
const PRICE = 'product-price, .price, [class*="price" i], [id^="price-" i], [data-product-price]';

/** Marks the block holding the product form and its price; false when the page has no form. */
async function markScope(page: Page): Promise<boolean> {
  return page.evaluate(
    ({ attribute, price }) => {
      document.querySelector(`[${attribute}]`)?.removeAttribute(attribute);
      const form = document.querySelector('form[action*="/cart/add"]');
      if (!form) {
        return false;
      }
      let scope: Element = form;
      for (let depth = 0; depth < 8 && scope.parentElement; depth += 1) {
        if (scope.querySelector(price) || scope.matches('main, body')) {
          break;
        }
        scope = scope.parentElement;
      }
      // The picker may sit outside the form (Horizon, Dawn): widen to a block holding both.
      for (let depth = 0; depth < 4 && scope.parentElement; depth += 1) {
        if (scope.querySelector('input[type="radio"], select') || scope.matches('main, body')) {
          break;
        }
        scope = scope.parentElement;
      }
      scope.setAttribute(attribute, '');
      return true;
    },
    { attribute: SCOPE, price: PRICE },
  );
}

/** Picks one option value like a shopper (radio, swatch label or dropdown); false when no control matches. */
async function pickOption(page: Page, name: string, value: string): Promise<boolean> {
  const scope = page.locator(`[${SCOPE}]`);
  const radios = scope.locator(`input[type="radio"][value="${attributeValue(value)}"]`);
  const count = await radios.count();
  for (let index = 0; index < count; index += 1) {
    const radio = radios.nth(index);
    const fieldName = (await radio.getAttribute('name')) ?? '';
    const legend = await radio
      .evaluate((input) => input.closest('fieldset')?.querySelector('legend')?.textContent ?? '')
      .catch(() => '');
    const matches =
      count === 1 ||
      fieldName.toLowerCase().startsWith(name.toLowerCase()) ||
      legend.trim().toLowerCase().startsWith(name.toLowerCase());
    if (!matches) {
      continue;
    }
    const id = await radio.getAttribute('id');
    const label = id ? scope.locator(`label[for="${attributeValue(id)}"]`).first() : null;
    if (label && (await label.isVisible().catch(() => false))) {
      await label.click();
    } else {
      await radio.check({ force: true });
    }
    return true;
  }
  const selects = scope.locator('select');
  for (let index = 0; index < (await selects.count()); index += 1) {
    const select = selects.nth(index);
    const option = await select.evaluate(
      (element, wanted) =>
        [...(element as HTMLSelectElement).options].find(
          (entry) => entry.value === wanted || entry.text.trim() === wanted,
        )?.value ?? null,
      value,
    );
    if (option !== null) {
      await select.selectOption(option);
      return true;
    }
  }
  return false;
}

/** Selects the variant; returns why it couldn't, or null once the form holds its id. */
async function selectVariant(
  page: Page,
  product: StorefrontProduct,
  variant: StorefrontVariant,
): Promise<string | null> {
  const formId = () =>
    page
      .locator('form[action*="/cart/add"] [name="id"]')
      .first()
      .evaluate((input) => (input as HTMLInputElement | HTMLSelectElement).value)
      .catch(() => '');
  if ((await formId()) === String(variant.id)) {
    return null;
  }
  // Themes with one dropdown of all variants.
  const variantSelect = page.locator('form[action*="/cart/add"] select[name="id"]').first();
  if (await variantSelect.count()) {
    await variantSelect.selectOption(String(variant.id)).catch(() => undefined);
  } else {
    for (const [index, value] of variant.options.entries()) {
      const name = product.options[index] ?? '';
      if (!(await pickOption(page, name, value))) {
        return `No control to pick ${name || 'option'} “${value}”`;
      }
    }
  }
  const deadline = Date.now() + SELECTION_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if ((await formId()) === String(variant.id)) {
      await waitForQuietNetwork(page, 300, 3_000);
      return null;
    }
    await page.waitForTimeout(150);
  }
  return 'The product form didn’t switch to this variant';
}

interface ShownState {
  prices: string[];
  addToCart: 'ENABLED' | 'DISABLED';
  image: string | null;
}

/** Prices in the product block, the add-to-cart state and the largest photo near the top. */
async function readShown(page: Page): Promise<ShownState> {
  return page.evaluate(
    ({ attribute, price }) => {
      const visible = (element: Element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          Number(style.opacity) > 0
        );
      };
      const scope = document.querySelector(`[${attribute}]`) ?? document.body;
      const prices = [...scope.querySelectorAll(price)]
        .filter((element) => visible(element) && /\d/.test(element.textContent ?? ''))
        // biome-ignore lint/performance/useDomNodeTextContent: the price as rendered; text hidden with display:none (another variant's price) mustn't count
        .map((element) => (element as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
        .filter((text, index, all) => text !== '' && all.indexOf(text) === index)
        .slice(0, 4);
      const form = document.querySelector('form[action*="/cart/add"]');
      const button = (form?.querySelector('[name="add"], [type="submit"]') ??
        document.querySelector('button[name="add"]')) as HTMLButtonElement | null;
      const blocked =
        !button ||
        button.disabled ||
        button.getAttribute('aria-disabled') === 'true' ||
        /sold out|unavailable|out of stock/i.test(button.textContent ?? '');
      const fold = window.innerHeight * 1.5;
      const photos = [...document.querySelectorAll('img')]
        .filter((image) => {
          const rect = image.getBoundingClientRect();
          return visible(image) && rect.top < fold && rect.width >= 150;
        })
        .sort((a, b) => {
          const area = (element: Element) => {
            const rect = element.getBoundingClientRect();
            return rect.width * rect.height;
          };
          return area(b) - area(a);
        });
      const photo = photos[0] as HTMLImageElement | undefined;
      return {
        prices,
        addToCart: blocked ? ('DISABLED' as const) : ('ENABLED' as const),
        image: photo ? photo.currentSrc || photo.src : null,
      };
    },
    { attribute: SCOPE, price: PRICE },
  );
}

const money = (cents: number, decimals: number) => (cents / 100).toFixed(decimals);

const priceShown = (prices: readonly string[], cents: number, decimals: number): boolean =>
  prices.some((text) =>
    amountsIn(text, decimals).some((amount) => Math.abs(amount - cents / 100) < 0.005),
  );

export interface VariantRunOptions {
  /** Opens a page like a shopper (the UX runner's blocked-aware navigation). */
  open: (page: Page, url: string) => Promise<void>;
}

/** Checks one product's variants; rows for the matrix, plus one `?variant=` deep link. */
export async function checkProductVariants(
  page: Page,
  plan: VariantProductPlan,
  options: VariantRunOptions,
): Promise<{ rows: VariantRow[]; deepLink: DeepLinkRow | null; skipped: string | null }> {
  await options.open(page, plan.url);
  const path = `${new URL(page.url()).pathname.replace(/\/$/, '')}.js`;
  const product = parseProductJson(
    await page
      .evaluate(
        async (url) => (await fetch(url, { headers: { accept: 'application/json' } })).json(),
        path,
      )
      .catch(() => null),
  );
  if (!product) {
    return { rows: [], deepLink: null, skipped: 'The platform’s product data couldn’t be read' };
  }
  if (product.variants.length < 2) {
    return { rows: [], deepLink: null, skipped: 'Only one variant' };
  }
  if (!(await markScope(page))) {
    return { rows: [], deepLink: null, skipped: 'No add-to-cart form on the page' };
  }
  const currency = await page
    .evaluate(
      () =>
        (window as { Shopify?: { currency?: { active?: string } } }).Shopify?.currency?.active ??
        null,
    )
    .catch(() => null);
  const decimals = currencyDecimals(currency);
  const admin = new Map(plan.admin?.variants.map((variant) => [variant.id, variant]) ?? []);
  const rows: VariantRow[] = [];
  const startId = await page
    .locator('form[action*="/cart/add"] [name="id"]')
    .first()
    .evaluate((input) => (input as HTMLInputElement).value)
    .catch(() => '');
  for (const variant of pickTargets(product.variants)) {
    const adminVariant = admin.get(variant.id);
    const base = {
      productUrl: plan.url,
      product: product.title || plan.admin?.title || plan.url,
      variantId: variant.id,
      variant: variant.title,
      admin: adminVariant
        ? {
            price: adminVariant.price,
            currency: plan.admin?.currency ?? '',
            available: adminVariant.available,
          }
        : null,
      expected: {
        price: money(variant.price, decimals),
        currency,
        available: variant.available,
        image: variant.image,
      },
    };
    const problem = await selectVariant(page, product, variant).catch(
      (error: unknown) =>
        `Picking failed: ${error instanceof Error ? error.message.split('\n')[0] : 'error'}`,
    );
    if (problem) {
      rows.push({
        ...base,
        shown: null,
        checks: { price: 'NA', url: 'NA', availability: 'NA', image: 'NA' },
        note: problem,
      });
      continue;
    }
    const shown = await readShown(page);
    const url = new URL(page.url());
    const onLoad = String(variant.id) === startId && rows.length === 0;
    rows.push({
      ...base,
      shown: {
        price: shown.prices[0] ?? null,
        url: `${url.pathname}${url.search}`,
        addToCart: shown.addToCart,
        image: shown.image,
      },
      checks: {
        price: priceShown(shown.prices, variant.price, decimals) ? 'PASS' : 'FAIL',
        // The variant selected on load needs no link update; its link is the deep-link check.
        url: onLoad
          ? 'NA'
          : url.searchParams.get('variant') === String(variant.id)
            ? 'PASS'
            : 'FAIL',
        availability: (shown.addToCart === 'ENABLED') === variant.available ? 'PASS' : 'FAIL',
        image: variant.image ? (sameImage(shown.image, variant.image) ? 'PASS' : 'FAIL') : 'NA',
      },
      note: null,
    });
  }
  // A `?variant=` link (ads, shopping feeds, shared links) must open on that variant.
  const linked =
    product.variants.slice(1).find((variant) => variant.available) ?? product.variants[1];
  let deepLink: DeepLinkRow | null = null;
  if (linked) {
    const target = new URL(plan.url);
    target.searchParams.set('variant', String(linked.id));
    await options.open(page, target.href);
    const formId = await page
      .locator('form[action*="/cart/add"] [name="id"]')
      .first()
      .evaluate((input) => (input as HTMLInputElement | HTMLSelectElement).value)
      .catch(() => '');
    await markScope(page);
    const shown = await readShown(page);
    deepLink = {
      productUrl: plan.url,
      variantId: linked.id,
      variant: linked.title,
      preselected: formId === String(linked.id),
      price: priceShown(shown.prices, linked.price, decimals) ? 'PASS' : 'FAIL',
    };
  }
  return { rows, deepLink, skipped: null };
}
