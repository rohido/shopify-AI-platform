import type {
  BlogFacts,
  CollectionFacts,
  ContentAiFacts,
  InventoryFacts,
  MediaFacts,
  ProductFacts,
  StoreInventoryLevel,
} from '@qa/core';
import type { RuleRunResult } from '../runner.js';
import { expectedFor, isAutomated } from './collection-conditions.js';
import {
  isBlank,
  isImage,
  isPublishedOn,
  levelsOf,
  liveProducts,
  locationsById,
  parseMoney,
  valueKey,
} from './helpers.js';
import { brokenLinksOf, internalLinkCount } from './rules/blog-rules.js';
import { isAvailable, isPublishedCollection } from './rules/collection-rules.js';
import { storeImages } from './rules/media-rules.js';
import type { AuditProduct, AuditVariant, StoreAuditInput } from './types.js';

/** Dashboard facts (PRD §6.3A–§6.9A). Option-dependent counts come from the rule results. */

const failedOf = (result: RuleRunResult, ruleId: string): number =>
  result.executions.find((execution) => execution.rule.id === ruleId)?.failed ?? 0;

const countWhere = <T>(items: readonly T[], test: (item: T) => boolean): number =>
  items.reduce((sum, item) => sum + (test(item) ? 1 : 0), 0);

export function productFacts(input: StoreAuditInput): ProductFacts {
  const live = liveProducts(input);
  const byStatus = { ACTIVE: 0, DRAFT: 0, ARCHIVED: 0, UNLISTED: 0 };
  for (const product of input.products) {
    byStatus[product.status] += 1;
  }
  const skuUse = new Map<string, number>();
  for (const product of input.products.filter((item) => item.status !== 'ARCHIVED')) {
    for (const variant of product.variants) {
      if (!isBlank(variant.sku)) {
        const key = valueKey(variant.sku ?? '');
        skuUse.set(key, (skuUse.get(key) ?? 0) + 1);
      }
    }
  }
  const invalidPrice = (variant: AuditVariant) => (parseMoney(variant.price) ?? -1) < 0;
  const noImage = (product: AuditProduct) => !product.media.some(isImage);
  const noDescription = (product: AuditProduct) => product.description.wordCount === 0;
  const liveVariants = live.flatMap((product) => product.variants);
  return {
    kind: 'CONTENT_PRODUCTS',
    totalProducts: input.products.length,
    byStatus,
    liveProducts: live.length,
    publishedOnlineStore: countWhere(input.products, (product) =>
      isPublishedOn(product.publications, 'Online Store'),
    ),
    withMultipleVariants: countWhere(input.products, (product) => product.variants.length > 1),
    totalVariants: input.products.reduce((sum, product) => sum + product.variants.length, 0),
    missingImages: countWhere(live, noImage),
    missingDescriptions: countWhere(live, noDescription),
    missingPrices: countWhere(live, (product) => product.variants.some(invalidPrice)),
    zeroPriceProducts: countWhere(live, (product) =>
      product.variants.some((variant) => parseMoney(variant.price) === 0),
    ),
    missingSkuProducts: countWhere(live, (product) =>
      product.variants.some((variant) => isBlank(variant.sku)),
    ),
    duplicateSkuProducts: countWhere(live, (product) =>
      product.variants.some(
        (variant) => !isBlank(variant.sku) && (skuUse.get(valueKey(variant.sku ?? '')) ?? 0) > 1,
      ),
    ),
    missingSeo: countWhere(
      live,
      (product) => isBlank(product.seoTitle) || isBlank(product.seoDescription),
    ),
    // Incomplete = missing something a shopper needs: title, description, image or a valid price.
    incomplete: countWhere(
      live,
      (product) =>
        isBlank(product.title) ||
        noDescription(product) ||
        noImage(product) ||
        product.variants.some(invalidPrice),
    ),
    tax: {
      taxableVariants: countWhere(liveVariants, (variant) => variant.taxable),
      nonTaxableVariants: countWhere(liveVariants, (variant) => !variant.taxable),
      mixedProducts: countWhere(live, (product) => {
        const taxable = countWhere(product.variants, (variant) => variant.taxable);
        return taxable > 0 && taxable < product.variants.length;
      }),
    },
  };
}

export function inventoryFacts(input: StoreAuditInput): InventoryFacts {
  const locations = locationsById(input);
  const activeLevels = (variant: AuditVariant): StoreInventoryLevel[] =>
    levelsOf(input, variant).filter(
      (level) => locations.get(level.locationExternalId)?.isActive ?? false,
    );
  const totalAvailable = (variant: AuditVariant) =>
    activeLevels(variant).reduce((sum, level) => sum + (level.quantities.available ?? 0), 0);
  const live = liveProducts(input);
  const tracked = live.flatMap((product) =>
    product.variants.filter((variant) => variant.inventoryTracked),
  );
  const stocked = tracked.filter((variant) => levelsOf(input, variant).length > 0);
  const hasDiscrepancy = (variant: AuditVariant): boolean => {
    const levels = levelsOf(input, variant);
    return (
      levels.length === 0 ||
      levels.some(
        (level) =>
          (level.quantities.available ?? 0) < 0 ||
          (level.quantities.committed ?? 0) >
            (level.quantities.on_hand ?? Number.POSITIVE_INFINITY),
      )
    );
  };
  return {
    kind: 'CONTENT_INVENTORY',
    inventoryItems: new Set(
      input.products.flatMap((product) =>
        product.variants.flatMap((variant) =>
          variant.inventoryItemId ? [variant.inventoryItemId] : [],
        ),
      ),
    ).size,
    trackedVariants: tracked.length,
    untrackedVariants: live.reduce(
      (sum, product) => sum + countWhere(product.variants, (variant) => !variant.inventoryTracked),
      0,
    ),
    zeroAvailableVariants: countWhere(stocked, (variant) => totalAvailable(variant) <= 0),
    negativeAvailableVariants: countWhere(stocked, (variant) =>
      levelsOf(input, variant).some((level) => (level.quantities.available ?? 0) < 0),
    ),
    positiveStockVariants: countWhere(stocked, (variant) => totalAvailable(variant) > 0),
    productsWithDiscrepancies: countWhere(live, (product) =>
      product.variants.some((variant) => variant.inventoryTracked && hasDiscrepancy(variant)),
    ),
    byLocation: input.locations.map((location) => {
      const levels = input.inventoryLevels.filter(
        (level) => level.locationExternalId === location.externalId,
      );
      const sum = (name: 'available' | 'on_hand' | 'committed' | 'incoming') =>
        levels.reduce((total, level) => total + (level.quantities[name] ?? 0), 0);
      return {
        externalId: location.externalId,
        name: location.name,
        isActive: location.isActive,
        fulfillsOnlineOrders: location.fulfillsOnlineOrders,
        levels: levels.length,
        available: sum('available'),
        onHand: sum('on_hand'),
        committed: sum('committed'),
        incoming: sum('incoming'),
      };
    }),
  };
}

export function collectionFacts(input: StoreAuditInput): CollectionFacts {
  const published = input.collections.filter(isPublishedCollection);
  const automated = input.collections.filter(isAutomated);
  const products = new Map(input.products.map((product) => [product.externalId, product]));
  return {
    kind: 'CONTENT_COLLECTIONS',
    total: input.collections.length,
    manual: countWhere(input.collections, (item) => item.collectionType === 'MANUAL'),
    automated: countWhere(input.collections, (item) => item.collectionType === 'SMART'),
    published: published.length,
    unpublished: input.collections.length - published.length,
    empty: countWhere(input.collections, (item) => item.productExternalIds.length === 0),
    withUnavailableProducts: countWhere(published, (item) =>
      item.productExternalIds.some((id) => {
        const product = products.get(id);
        return product !== undefined && !isAvailable(input, product);
      }),
    ),
    missingImage: countWhere(published, (item) => isBlank(item.imageUrl)),
    missingDescription: countWhere(published, (item) => item.description.wordCount === 0),
    missingSeo: countWhere(
      published,
      (item) => isBlank(item.seoTitle) || isBlank(item.seoDescription),
    ),
    productsInNoCollection: countWhere(
      liveProducts(input),
      (product) => product.collectionIds.length === 0,
    ),
    membershipChecked: automated.filter((item) => expectedFor(input, item) !== null).length,
    membershipNotChecked: automated.filter((item) => expectedFor(input, item) === null).length,
  };
}

export function blogFacts(input: StoreAuditInput): BlogFacts {
  const now = Date.parse(input.now);
  const published = input.articles.filter((article) => article.isPublished);
  const scheduled = (publishedAt: string | null) =>
    publishedAt !== null && Date.parse(publishedAt) > now;
  return {
    kind: 'CONTENT_BLOGS',
    blogs: input.blogs.length,
    articles: input.articles.length,
    published: published.length,
    drafts: countWhere(input.articles, (a) => !a.isPublished && !scheduled(a.publishedAt)),
    scheduled: countWhere(input.articles, (a) => !a.isPublished && scheduled(a.publishedAt)),
    withoutImage: countWhere(published, (article) => isBlank(article.imageUrl)),
    withoutExcerpt: countWhere(published, (article) => isBlank(article.summary)),
    missingSeo: countWhere(published, (a) => isBlank(a.seoTitle) || isBlank(a.seoDescription)),
    withBrokenStoreLinks: countWhere(published, (a) => brokenLinksOf(input, a).length > 0),
    withoutInternalLinks: countWhere(published, (a) => internalLinkCount(input, a) === 0),
  };
}

export function mediaFacts(input: StoreAuditInput, result: RuleRunResult): MediaFacts {
  const images = storeImages(input);
  return {
    kind: 'CONTENT_MEDIA',
    totalImages: images.length,
    productImages: countWhere(images, (image) => image.owner === 'Product'),
    collectionImages: countWhere(images, (image) => image.owner === 'Collection'),
    articleImages: countWhere(images, (image) => image.owner === 'Article'),
    withoutAlt: countWhere(images, (image) => isBlank(image.alt)),
    oversizedDimensions: failedOf(result, 'content.media.dimensions_oversized'),
    undersized: failedOf(result, 'content.media.dimensions_undersized'),
    inconsistentAspectProducts: failedOf(result, 'content.media.aspect_inconsistent'),
    failed: liveProducts(input).reduce(
      (sum, product) => sum + countWhere(product.media, (item) => item.status === 'FAILED'),
      0,
    ),
    probedFiles: Object.keys(input.imageBytes).length,
    oversizedFiles: failedOf(result, 'content.media.file_oversized'),
    analysedImages: Object.keys(input.imageSignals).length,
    blurryImages: failedOf(result, 'content.media.blurry'),
    duplicatePictures: failedOf(result, 'content.media.duplicate_across_products'),
  };
}

/** What the AI content review read this audit (P12-03). */
export function contentAiFacts(input: StoreAuditInput): ContentAiFacts {
  const reviews = input.contentReviews?.reviews ?? [];
  return {
    kind: 'CONTENT_AI',
    reviewed: reviews.length,
    fromCache: reviews.filter((review) => review.cached).length,
    withIssues: reviews.filter((review) => review.issues.length > 0).length,
    issues: reviews.reduce((total, review) => total + review.issues.length, 0),
    unreviewed: input.contentReviews?.unreviewed ?? [],
    models: [...new Set(reviews.map((review) => review.model))],
  };
}
