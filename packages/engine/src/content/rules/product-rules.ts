import { evidenceList } from '@qa/core';
import { z } from 'zod';
import { groupBy, shortHash } from '../../rules/helpers.js';
import {
  duplicateRule,
  productRule,
  spellingRule,
  summaryRule,
  variantRule,
} from '../factories.js';
import {
  excerpt,
  gtinCheck,
  isBlank,
  isGoods,
  isImage,
  isPublishedOn,
  liveProducts,
  parseMoney,
  valueKey,
} from '../helpers.js';
import type { AuditProduct, AuditVariant, StoreAuditInput } from '../types.js';

const product = { category: 'PRODUCT_DATA' } as const;
const NONE: [] = [];

export const variantLabel = (item: AuditProduct, variant: AuditVariant): string =>
  item.hasOnlyDefaultVariant ? item.title : `${item.title} — ${variant.title}`;

/** Products whose variants feed operations (archived ones no longer do). */
const operationalVariants = (input: StoreAuditInput) =>
  input.products
    .filter((item) => item.status !== 'ARCHIVED')
    .flatMap((item) => item.variants.map((variant) => ({ product: item, variant })));

const tagSchema = z.array(z.string().trim().min(1).max(255)).max(100);
const hasTag = (item: AuditProduct, tags: readonly string[]): boolean => {
  const wanted = new Set(tags.map(valueKey));
  return item.tags.some((tag) => wanted.has(valueKey(tag)));
};

/** `base` when `handle` is a numbered copy of an existing handle ("shirt-1" next to "shirt"). */
export function numberedCopyOf(handle: string, handles: ReadonlySet<string>): string | null {
  const match = /^(.+)-\d+$/.exec(handle);
  return match?.[1] && handles.has(match[1]) ? match[1] : null;
}

// ---------- titles & descriptions ----------

export const titleMissing = productRule({
  ...product,
  id: 'content.product.title_missing',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Product has no title',
  description: 'Shoppers, search engines and marketplace feeds identify a product by its title.',
  recommendation: 'Give the product a clear, descriptive title.',
  check: (item) => (isBlank(item.title) ? { evidence: NONE } : null),
});

export const titleDuplicate = duplicateRule({
  ...product,
  id: 'content.product.title_duplicate',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Products share the same title',
  description:
    'Identical titles make products hard to tell apart in search, collections and feeds, and the pages compete with each other in search results.',
  recommendation:
    'Make each title distinct — add the attribute that sets the product apart (model, material, size range).',
  keyPrefix: 'product-title',
  label: 'title',
  noun: 'products',
  items: liveProducts,
  value: (item) => item.title,
  columns: ['Product', 'Handle', 'Status'],
  row: (item) => [item.title, item.handle, item.status],
});

export const descriptionMissing = productRule({
  ...product,
  id: 'content.product.description_missing',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Product has no description',
  description:
    'A product page without a description gives shoppers nothing to decide on and search engines nothing to rank.',
  recommendation: 'Write a description covering what it is, key specifications and who it is for.',
  check: (item) => (item.description.wordCount === 0 ? { evidence: NONE } : null),
});

export const descriptionShort = productRule({
  ...product,
  id: 'content.product.description_short',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Product description is very short',
  description:
    'Very short descriptions rarely answer shoppers’ questions and read as thin content.',
  recommendation: 'Expand the description with specifications, materials, sizing and use cases.',
  options: z.object({ minWords: z.number().int().min(1).max(2000).default(30) }),
  appliesTo: (item) => item.description.wordCount > 0,
  check: (item, _input, { minWords }) =>
    item.description.wordCount < minWords
      ? {
          detail: `${item.description.wordCount} words (minimum ${minWords})`,
          evidence: [{ kind: 'text', label: 'Description', value: excerpt(item.description.text) }],
        }
      : null,
});

export const descriptionDuplicate = duplicateRule({
  ...product,
  id: 'content.product.description_duplicate',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Products share the same description',
  description:
    'Copied descriptions are duplicate content: search engines pick one page and shoppers can’t tell products apart.',
  recommendation:
    'Write a unique description for each product, at least for its distinctive details.',
  keyPrefix: 'product-description',
  label: 'description',
  noun: 'products',
  items: liveProducts,
  value: (item) => item.description.text,
  normalize: (text) => shortHash(valueKey(text)),
  columns: ['Product', 'Handle', 'Words'],
  row: (item) => [item.title, item.handle, String(item.description.wordCount)],
});

// ---------- vendor, type, category, tags ----------

export const vendorMissing = productRule({
  ...product,
  id: 'content.product.vendor_missing',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Product has no vendor',
  description: 'Vendor (brand) powers filters, automated collections, reports and shopping feeds.',
  recommendation: 'Set the vendor to the product’s brand or manufacturer.',
  check: (item) => (isBlank(item.vendor) ? { evidence: NONE } : null),
});

export const vendorInconsistent = spellingRule({
  ...product,
  id: 'content.product.vendor_inconsistent',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Vendor written in different ways',
  description:
    'One brand spelled several ways splits vendor filters, automated collections and sales reports.',
  recommendation: 'Pick one spelling and update the products that use the others.',
  keyPrefix: 'vendor',
  label: 'Vendor',
  values: (input) => liveProducts(input).map((item) => item.vendor ?? ''),
});

export const typeMissing = productRule({
  ...product,
  id: 'content.product.type_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Product has no product type',
  description: 'Product type groups products for filters, automated collections and reports.',
  recommendation: 'Set a product type consistent with similar products.',
  check: (item) => (isBlank(item.productType) ? { evidence: NONE } : null),
});

export const typeInconsistent = spellingRule({
  ...product,
  id: 'content.product.type_inconsistent',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Product type written in different ways',
  description: 'One product type spelled several ways splits filters, collections and reports.',
  recommendation: 'Pick one spelling and update the products that use the others.',
  keyPrefix: 'product-type',
  label: 'Product type',
  values: (input) => liveProducts(input).map((item) => item.productType ?? ''),
});

export const categoryMissing = productRule({
  ...product,
  id: 'content.product.category_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Product has no standard category',
  description:
    'The standard product category feeds marketplace and ad-channel mapping, category metafields and some tax calculations.',
  recommendation: 'Assign the most specific matching category from the standard product taxonomy.',
  check: (item) => (isBlank(item.category) ? { evidence: NONE } : null),
});

export const tagsInconsistent = spellingRule({
  ...product,
  id: 'content.product.tags_inconsistent',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Tag written in different ways',
  description:
    'Tags that differ only in case, spacing or punctuation break tag-based collections, filters and automations.',
  recommendation: 'Merge the spellings into one tag.',
  keyPrefix: 'tag',
  label: 'Tag',
  values: (input) => liveProducts(input).flatMap((item) => item.tags),
});

export const tagsMissing = productRule({
  ...product,
  id: 'content.product.tags_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  defaultEnabled: false,
  title: 'Product has no tags',
  description: 'Stores that build collections and filters from tags miss untagged products.',
  recommendation: 'Tag the product consistently with similar products.',
  check: (item) => (item.tags.length === 0 ? { evidence: NONE } : null),
});

// ---------- pricing ----------

export const priceInvalid = variantRule({
  ...product,
  id: 'content.product.price_invalid',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Variant price is missing, invalid or negative',
  description:
    'A missing, malformed or negative price is a data defect that breaks checkout and feeds.',
  recommendation: 'Set a valid selling price for the variant.',
  check: ({ variant }) => {
    const amount = parseMoney(variant.price);
    if (amount === null) {
      return { detail: `Price “${variant.price}”`, evidence: NONE };
    }
    return amount < 0 ? { detail: `Negative price ${variant.price}`, evidence: NONE } : null;
  },
});

export const priceZero = variantRule({
  ...product,
  id: 'content.product.price_zero',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Variant is priced at zero',
  description:
    'A zero price lets shoppers check out for free — fine for samples or gifts, a costly mistake otherwise.',
  recommendation:
    'Set the correct price, or tag intentionally free products with one of the allowed tags.',
  options: z.object({ allowedTags: tagSchema.default(['free', 'free-gift', 'gift', 'sample']) }),
  appliesTo: ({ product: item }, _input, { allowedTags }) => !hasTag(item, allowedTags),
  check: ({ variant }) =>
    parseMoney(variant.price) === 0 ? { detail: `Price ${variant.price}`, evidence: NONE } : null,
});

export const compareAtNotHigher = variantRule({
  ...product,
  id: 'content.product.compare_at_not_higher',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Compare-at price is not higher than the price',
  description:
    'A compare-at price at or below the selling price shows no discount (or a fake one) and is often a pricing mistake. A compare-at price is optional — only set ones are checked.',
  recommendation: 'Raise the compare-at price above the price, or clear it if there is no sale.',
  appliesTo: ({ variant }) => (parseMoney(variant.compareAtPrice) ?? 0) > 0,
  check: ({ variant }) => {
    const price = parseMoney(variant.price);
    const compareAt = parseMoney(variant.compareAtPrice);
    return price !== null && compareAt !== null && compareAt <= price
      ? { detail: `Compare-at ${variant.compareAtPrice} ≤ price ${variant.price}`, evidence: NONE }
      : null;
  },
});

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : (sorted[middle] ?? 0);
};

export const variantPriceOutlier = productRule({
  ...product,
  id: 'content.product.variant_price_outlier',
  severity: 'LOW',
  findingType: 'WARNING',
  confidence: 0.7,
  title: 'Variant price far from its siblings',
  description:
    'A variant priced many times above or below the product’s other variants is usually a typo (a missing or extra digit).',
  recommendation: 'Check the flagged variant prices against your price list.',
  options: z.object({
    ratio: z.number().min(1.5).max(100).default(3),
    minVariants: z.number().int().min(2).max(100).default(3),
  }),
  appliesTo: (item, _input, { minVariants }) =>
    isGoods(item) && item.variants.length >= minVariants,
  check: (item, _input, { ratio }) => {
    const priced = item.variants
      .map((variant) => ({ variant, amount: parseMoney(variant.price) }))
      .filter(
        (entry): entry is { variant: AuditVariant; amount: number } => (entry.amount ?? 0) > 0,
      );
    if (priced.length < 3) {
      return null;
    }
    const typical = median(priced.map((entry) => entry.amount));
    const outliers = priced.filter(
      (entry) => entry.amount > typical * ratio || entry.amount < typical / ratio,
    );
    return outliers.length === 0
      ? null
      : {
          detail: `${outliers.length} of ${priced.length} variants vs median ${typical.toFixed(2)}`,
          evidence: [
            {
              kind: 'table',
              label: 'Variant prices',
              columns: ['Variant', 'SKU', 'Price', 'Outlier'],
              rows: priced.map((entry) => [
                entry.variant.title,
                entry.variant.sku ?? '—',
                entry.variant.price,
                outliers.includes(entry) ? 'yes' : '',
              ]),
            },
          ],
        };
  },
});

// ---------- SKU & barcode ----------

export const skuMissing = variantRule({
  ...product,
  id: 'content.product.sku_missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Variant has no SKU',
  description:
    'SKUs connect variants to fulfilment, inventory and accounting systems; variants without one are hard to track.',
  recommendation: 'Give every variant a unique SKU.',
  options: z.object({ onlyTracked: z.boolean().default(false) }),
  appliesTo: ({ product: item, variant }, _input, { onlyTracked }) =>
    isGoods(item) && (!onlyTracked || variant.inventoryTracked),
  check: ({ variant }) => (isBlank(variant.sku) ? { evidence: NONE } : null),
});

export const skuDuplicate = duplicateRule({
  ...product,
  id: 'content.product.sku_duplicate',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'SKU used by several variants',
  description:
    'A SKU shared by different variants mixes up stock, fulfilment and reporting in every connected system.',
  recommendation: 'Give each variant its own SKU.',
  keyPrefix: 'sku',
  label: 'SKU',
  noun: 'variants',
  items: operationalVariants,
  value: ({ variant }) => variant.sku,
  columns: ['Product', 'Variant', 'SKU', 'Status'],
  row: ({ product: item, variant }) => [item.title, variant.title, variant.sku ?? '', item.status],
});

export const barcodeInvalid = variantRule({
  ...product,
  id: 'content.product.barcode_invalid',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Barcode fails the GTIN check digit',
  description:
    'A GTIN (UPC/EAN/ISBN) with a wrong check digit is rejected by marketplaces and ad channels. Barcodes that aren’t GTIN-shaped are not checked.',
  recommendation: 'Copy the barcode again from the packaging or supplier data.',
  appliesTo: ({ variant }) =>
    !isBlank(variant.barcode) && gtinCheck(variant.barcode ?? '') !== null,
  check: ({ variant }) =>
    gtinCheck(variant.barcode ?? '') === false
      ? { detail: `Barcode ${variant.barcode}`, evidence: NONE }
      : null,
});

export const barcodeDuplicate = duplicateRule({
  ...product,
  id: 'content.product.barcode_duplicate',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Barcode used by several variants',
  description:
    'Each sellable item needs its own barcode; shared barcodes break scanning and feeds.',
  recommendation: 'Give each variant its own barcode.',
  keyPrefix: 'barcode',
  label: 'barcode',
  noun: 'variants',
  items: operationalVariants,
  value: ({ variant }) => variant.barcode,
  columns: ['Product', 'Variant', 'Barcode', 'Status'],
  row: ({ product: item, variant }) => [
    item.title,
    variant.title,
    variant.barcode ?? '',
    item.status,
  ],
});

export const barcodeMissing = variantRule({
  ...product,
  id: 'content.product.barcode_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  defaultEnabled: false,
  title: 'Variant has no barcode',
  description: 'Marketplaces and shopping ads often require a GTIN for branded products.',
  recommendation: 'Add the GTIN (UPC/EAN) from the packaging or supplier.',
  check: ({ variant }) => (isBlank(variant.barcode) ? { evidence: NONE } : null),
});

// ---------- variants & options ----------

const optionKey = (variant: AuditVariant): string =>
  variant.options.map((option) => `${valueKey(option.name)}=${valueKey(option.value)}`).join('|');

export const variantDuplicateOptions = productRule({
  ...product,
  id: 'content.product.variant_duplicate_options',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Variants with the same option combination',
  description: 'Shoppers can’t pick between variants whose options are identical.',
  recommendation: 'Change or remove the duplicate variant.',
  appliesTo: (item) => item.variants.length > 1,
  check: (item) => {
    const clashes = [...groupBy(item.variants, optionKey)].filter(([, group]) => group.length > 1);
    return clashes.length === 0
      ? null
      : {
          detail: clashes.map(([, group]) => group[0]?.title ?? '').join(', '),
          evidence: [
            evidenceList(
              'Duplicate combinations',
              clashes.map(([, group]) => `${group[0]?.title} × ${group.length}`),
            ),
          ],
        };
  },
});

export const variantOptionMissing = variantRule({
  ...product,
  id: 'content.product.variant_option_missing',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Variant is missing an option value',
  description:
    'A variant without a value for one of the product’s options can’t be selected properly.',
  recommendation: 'Fill in every option value for the variant.',
  appliesTo: ({ product: item }) => !item.hasOnlyDefaultVariant,
  check: ({ product: item, variant }) => {
    const names = new Set(
      item.variants.flatMap((sibling) => sibling.options.map((option) => option.name)),
    );
    const missing = [...names].filter(
      (name) => !variant.options.some((option) => option.name === name && !isBlank(option.value)),
    );
    return missing.length === 0
      ? null
      : { detail: `Missing: ${missing.join(', ')}`, evidence: NONE };
  },
});

// ---------- images, SEO, handle, publishing, metafields ----------

export const imagesMissing = productRule({
  ...product,
  id: 'content.product.images_missing',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Product has no images',
  description: 'Products without images convert poorly and are rejected by most shopping channels.',
  recommendation: 'Upload at least one clear product image.',
  check: (item) => (item.media.some(isImage) ? null : { evidence: NONE }),
});

export const seoMissing = productRule({
  ...product,
  id: 'content.product.seo_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Search listing not customised',
  description:
    'Without an SEO title and description Shopify falls back to the product title and the start of the description, which is rarely the best search snippet.',
  recommendation: 'Write an SEO title (≤ 60 characters) and meta description (≤ 160 characters).',
  check: (item) => {
    const missing = [
      isBlank(item.seoTitle) ? 'SEO title' : null,
      isBlank(item.seoDescription) ? 'SEO description' : null,
    ].filter((label): label is string => label !== null);
    return missing.length === 0
      ? null
      : { detail: `Missing ${missing.join(' and ')}`, evidence: NONE };
  },
});

export const handleQuality = productRule({
  ...product,
  id: 'content.product.handle_quality',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Product URL handle could be cleaner',
  description:
    'Handles such as “shirt-1” or “copy-of-shirt” come from duplicated products and look untidy in URLs and search results.',
  recommendation:
    'Rename the handle to a short, descriptive slug (Shopify can redirect the old URL).',
  options: z.object({ maxLength: z.number().int().min(20).max(255).default(70) }),
  check: (item, input, { maxLength }) => {
    const handles = new Set(input.products.map((other) => other.handle));
    const base = numberedCopyOf(item.handle, handles);
    const problems = [
      base ? `numbered copy of “${base}”` : null,
      /(^|-)copy(-of)?(-|$)/.test(item.handle) ? 'contains “copy”' : null,
      item.handle.length > maxLength ? `${item.handle.length} characters` : null,
    ].filter((problem): problem is string => problem !== null);
    return problems.length === 0
      ? null
      : {
          detail: problems.join('; '),
          evidence: [{ kind: 'text', label: 'Handle', value: item.handle }],
        };
  },
});

export const notPublished = productRule({
  ...product,
  id: 'content.product.not_published',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Active product not on an intended sales channel',
  description:
    'An active product that isn’t published to the store’s sales channel can’t be bought there. Channels nobody publishes to (e.g. a headless store without Online Store) are skipped.',
  recommendation: 'Publish the product to the channel, or set it to draft if it isn’t ready.',
  options: z.object({ channels: tagSchema.default(['Online Store']) }),
  appliesTo: (item) => item.status === 'ACTIVE',
  check: (item, input, { channels }) => {
    const inUse = channels.filter((channel) =>
      input.products.some((other) => isPublishedOn(other.publications, channel)),
    );
    const missing = inUse.filter((channel) => !isPublishedOn(item.publications, channel));
    return missing.length === 0
      ? null
      : { detail: `Not published to ${missing.join(', ')}`, evidence: NONE };
  },
});

export const requiredMetafields = productRule({
  ...product,
  id: 'content.product.required_metafields',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Required product information missing',
  description:
    'Category-specific details your store requires (care instructions, dimensions, materials…) are missing. Requirements are configured per product type.',
  recommendation: 'Fill in the listed metafields for the product.',
  options: z.object({
    requirements: z
      .array(
        z.object({
          /** Applies to every product type when null. */
          productType: z.string().trim().min(1).nullable().default(null),
          namespace: z.string().trim().min(1).max(255),
          key: z.string().trim().min(1).max(255),
          label: z.string().trim().min(1).max(100).optional(),
        }),
      )
      .max(100)
      .default([]),
  }),
  appliesTo: (item, _input, { requirements }) =>
    requirements.some(
      (requirement) =>
        requirement.productType === null ||
        valueKey(requirement.productType) === valueKey(item.productType ?? ''),
    ),
  check: (item, _input, { requirements }) => {
    const missing = requirements
      .filter(
        (requirement) =>
          requirement.productType === null ||
          valueKey(requirement.productType) === valueKey(item.productType ?? ''),
      )
      .filter(
        (requirement) =>
          !item.metafields.some(
            (metafield) =>
              metafield.namespace === requirement.namespace &&
              metafield.key === requirement.key &&
              !isBlank(metafield.value),
          ),
      )
      .map((requirement) => requirement.label ?? `${requirement.namespace}.${requirement.key}`);
    return missing.length === 0
      ? null
      : {
          detail: `Missing ${missing.join(', ')}`,
          evidence: [evidenceList('Missing fields', missing)],
        };
  },
});

// ---------- tax configuration (PRD §6.5: observations, never compliance claims) ----------

const tax = { category: 'PRODUCT_DATA' } as const;

export const taxMixed = productRule({
  ...tax,
  id: 'content.tax.mixed_taxable',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Variants of one product have different tax settings',
  description:
    'Some variants charge tax and others don’t. That is occasionally intended, but usually a configuration slip. Tax depends on location, market and registrations — this is a configuration observation, not a compliance finding.',
  recommendation: 'Confirm the intended tax setting and align the variants.',
  appliesTo: (item) => item.variants.length > 1,
  check: (item) => {
    const taxable = item.variants.filter((variant) => variant.taxable);
    return taxable.length === 0 || taxable.length === item.variants.length
      ? null
      : {
          detail: `${taxable.length} of ${item.variants.length} variants charge tax`,
          evidence: [
            {
              kind: 'table',
              label: 'Tax setting by variant',
              columns: ['Variant', 'SKU', 'Charges tax'],
              rows: item.variants.map((variant) => [
                variant.title,
                variant.sku ?? '—',
                variant.taxable ? 'yes' : 'no',
              ]),
            },
          ],
        };
  },
});

export const taxNonTaxable = summaryRule({
  ...tax,
  id: 'content.tax.non_taxable_products',
  severity: 'INFO',
  findingType: 'INFO',
  title: 'Products set not to charge tax',
  description:
    'These products never charge tax. Whether tax is due depends on the buyer’s location, market, product category, registrations and overrides — verify per market before treating this as a problem.',
  recommendation: 'Confirm with your tax settings or advisor that these products are exempt.',
  listLabel: 'Products',
  collect: (input) => {
    const live = liveProducts(input).filter(isGoods);
    return {
      considered: live.length,
      affected: live
        .filter((item) => item.variants.length > 0 && item.variants.every((v) => !v.taxable))
        .map((item) => item.title),
    };
  },
  summarize: (affected, considered) =>
    `${affected} of ${considered} live products don’t charge tax`,
});
