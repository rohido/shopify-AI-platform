import { evidenceList } from '@qa/core';
import { z } from 'zod';
import type { Finding, Rule } from '../../types.js';
import { defineRule } from '../../types.js';
import { productRule } from '../factories.js';
import { isBlank, isImage, liveProducts } from '../helpers.js';
import type { ImageAnalysis, StoreAuditInput } from '../types.js';
import { isPublishedCollection } from './collection-rules.js';

const media = { module: 'CONTENT', category: 'MEDIA' } as const;

/** Any image the store shows: product media, collection images, article featured images. */
export interface ImageRef {
  key: string;
  owner: 'Product' | 'Collection' | 'Article';
  ownerTitle: string;
  ownerId: string;
  adminUrl: string | null;
  pageUrl: string | null;
  url: string | null;
  alt: string | null;
  width: number | null;
  height: number | null;
}

/** Images of live products, published collections and published articles. */
export function storeImages(input: StoreAuditInput): ImageRef[] {
  return [
    ...liveProducts(input).flatMap((product) =>
      product.media.filter(isImage).map(
        (item): ImageRef => ({
          key: item.externalId,
          owner: 'Product',
          ownerTitle: product.title,
          ownerId: product.externalId,
          adminUrl: product.adminUrl,
          pageUrl: product.onlineStoreUrl,
          url: item.url,
          alt: item.alt,
          width: item.width,
          height: item.height,
        }),
      ),
    ),
    ...input.collections
      .filter((collection) => isPublishedCollection(collection) && !isBlank(collection.imageUrl))
      .map(
        (collection): ImageRef => ({
          key: `collection-image:${collection.externalId}`,
          owner: 'Collection',
          ownerTitle: collection.title,
          ownerId: collection.externalId,
          adminUrl: collection.adminUrl,
          pageUrl: null,
          url: collection.imageUrl,
          alt: collection.imageAlt,
          width: collection.imageWidth,
          height: collection.imageHeight,
        }),
      ),
    ...input.articles
      .filter((article) => article.isPublished && !isBlank(article.imageUrl))
      .map(
        (article): ImageRef => ({
          key: `article-image:${article.externalId}`,
          owner: 'Article',
          ownerTitle: article.title,
          ownerId: article.externalId,
          adminUrl: article.adminUrl,
          pageUrl: null,
          url: article.imageUrl,
          alt: article.imageAlt,
          width: article.imageWidth,
          height: article.imageHeight,
        }),
      ),
  ];
}

const memoImages = new WeakMap<StoreAuditInput, ImageRef[]>();
const imagesOf = (input: StoreAuditInput): ImageRef[] => {
  let images = memoImages.get(input);
  if (!images) {
    images = storeImages(input);
    memoImages.set(input, images);
  }
  return images;
};

const dimensions = (image: ImageRef): string =>
  image.width && image.height ? `${image.width} × ${image.height} px` : 'unknown size';

/** One issue per image that fails `check`. */
function imageRule<Options>(spec: {
  id: string;
  severity: 'MEDIUM' | 'LOW';
  findingType: 'WARNING' | 'RECOMMENDATION';
  confidence?: number;
  title: string;
  description: string;
  recommendation: string;
  options: z.ZodType<Options>;
  appliesTo: (image: ImageRef, input: StoreAuditInput, options: Options) => boolean;
  check: (image: ImageRef, input: StoreAuditInput, options: Options) => string | null;
}): Rule<StoreAuditInput> {
  const { appliesTo, check, ...meta } = spec;
  return defineRule<StoreAuditInput, Options>({
    ...media,
    ...meta,
    scope: 'MEDIA',
    evaluate(input, options) {
      const images = imagesOf(input).filter((image) => appliesTo(image, input, options));
      const findings: Finding[] = [];
      for (const image of images) {
        const detail = check(image, input, options);
        if (detail === null) {
          continue;
        }
        findings.push({
          entityKey: image.key,
          pageUrl: image.pageUrl,
          title: `${spec.title} — ${image.ownerTitle}`,
          detail,
          evidence: [
            {
              kind: 'record',
              label: `${image.owner} image`,
              source: input.source,
              externalId: image.ownerId,
              adminUrl: image.adminUrl,
              fields: [
                { name: image.owner, value: image.ownerTitle },
                { name: 'Dimensions', value: dimensions(image) },
                ...(image.alt ? [{ name: 'Alt text', value: image.alt }] : []),
              ],
            },
            ...(image.url ? [{ kind: 'url' as const, label: 'Image', url: image.url }] : []),
          ],
        });
      }
      return { applicable: images.length, findings, checked: images.map((image) => image.key) };
    },
  });
}

const noOptions = z.object({});
const always = () => true;

export const imageAltMissing = imageRule({
  id: 'content.media.alt_missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Image has no alt text',
  description:
    'Screen-reader users and search engines rely on alt text to understand product, collection and article images.',
  recommendation: 'Describe what the image shows (product, colour, angle) in its alt text.',
  options: noOptions,
  appliesTo: always,
  check: (image) => (isBlank(image.alt) ? 'No alt text' : null),
});

export const imageDimensionsOversized = imageRule({
  id: 'content.media.dimensions_oversized',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Image dimensions are unusually large',
  description:
    'Originals above a few thousand pixels slow uploads, feeds and themes that load the original. The CDN resizes on request, so this is an optimization, not a defect.',
  recommendation: 'Upload images at most about 4000 px on the longest side.',
  options: z.object({ maxPixels: z.number().int().min(1000).max(20_000).default(4000) }),
  appliesTo: (image) => image.width !== null && image.height !== null,
  check: (image, _input, { maxPixels }) =>
    Math.max(image.width ?? 0, image.height ?? 0) > maxPixels
      ? `${dimensions(image)} (max ${maxPixels} px)`
      : null,
});

export const imageDimensionsUndersized = imageRule({
  id: 'content.media.dimensions_undersized',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Product image is too small',
  description:
    'Small product images look blurry on large and high-density screens and can’t be zoomed.',
  recommendation: 'Upload product images at least 800 px (ideally 2048 px) on the longest side.',
  options: z.object({ minPixels: z.number().int().min(100).max(5000).default(800) }),
  appliesTo: (image) => image.owner === 'Product' && image.width !== null && image.height !== null,
  check: (image, _input, { minPixels }) =>
    Math.max(image.width ?? 0, image.height ?? 0) < minPixels
      ? `${dimensions(image)} (min ${minPixels} px)`
      : null,
});

export const imageFileOversized = imageRule({
  id: 'content.media.file_oversized',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Image file is unnecessarily large',
  description:
    'The original file is heavy. The CDN serves resized, re-encoded copies on request, so this mainly matters where the original is loaded (some themes, feeds, downloads). Only a sample of images is measured each audit.',
  recommendation:
    'Compress the original (or export it as WebP/AVIF/quality-80 JPEG) and re-upload.',
  options: z.object({ maxKilobytes: z.number().int().min(50).max(50_000).default(1024) }),
  appliesTo: (image, input) => image.url !== null && input.imageBytes[image.url] !== undefined,
  check: (image, input, { maxKilobytes }) => {
    const bytes = image.url ? input.imageBytes[image.url] : undefined;
    return bytes !== undefined && bytes > maxKilobytes * 1024
      ? `${Math.round(bytes / 1024)} KB (max ${maxKilobytes} KB)`
      : null;
  },
});

export const mediaProcessingFailed = productRule({
  category: 'MEDIA',
  id: 'content.media.processing_failed',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Product media failed to process',
  description:
    'Media the platform failed to process shows as broken or missing on the product page.',
  recommendation: 'Delete the failed media and upload it again.',
  check: (product) => {
    const failed = product.media.filter((item) => item.status === 'FAILED');
    return failed.length === 0
      ? null
      : {
          detail: `${failed.length} failed item${failed.length === 1 ? '' : 's'}`,
          evidence: [
            evidenceList(
              'Failed media',
              failed.map((item) => item.url ?? item.externalId),
            ),
          ],
        };
  },
});

export const imageAspectInconsistent = productRule({
  category: 'MEDIA',
  id: 'content.media.aspect_inconsistent',
  severity: 'LOW',
  findingType: 'WARNING',
  confidence: 0.8,
  title: 'Product gallery mixes image shapes',
  description:
    'Images with different aspect ratios make galleries jump in height and get cropped unevenly in collection grids.',
  recommendation: 'Crop the product’s images to one aspect ratio (e.g. all square).',
  options: z.object({ tolerance: z.number().min(0.01).max(0.5).default(0.05) }),
  appliesTo: (product) =>
    product.media.filter((item) => isImage(item) && item.width && item.height).length > 1,
  check: (product, _input, { tolerance }) => {
    const images = product.media.filter((item) => isImage(item) && item.width && item.height);
    const ratios = images.map((item) => (item.width ?? 1) / (item.height ?? 1));
    // Reference: the most common ratio (rounded), so one odd image is the one flagged.
    const counts = new Map<string, number>();
    for (const ratio of ratios) {
      const key = ratio.toFixed(2);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const reference = Number([...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ratios[0]);
    const odd = images.filter(
      (_item, index) => Math.abs((ratios[index] ?? reference) - reference) / reference > tolerance,
    );
    return odd.length === 0
      ? null
      : {
          detail: `${odd.length} of ${images.length} images differ from ${reference.toFixed(2)}:1`,
          evidence: [
            {
              kind: 'table',
              label: 'Image shapes',
              columns: ['Position', 'Dimensions', 'Ratio'],
              rows: images.map((item, index) => [
                String(item.position),
                `${item.width} × ${item.height}`,
                `${(ratios[index] ?? 0).toFixed(2)}:1${odd.includes(item) ? ' (odd)' : ''}`,
              ]),
            },
          ],
        };
  },
});

// ---------- downloaded-image checks (P8-04) ----------

/**
 * The images to download and measure, most useful first: every live product's main image, then
 * further gallery images in position order, then collection and article images.
 */
export function imagesToAnalyse(input: StoreAuditInput, limit: number): string[] {
  const products = [...liveProducts(input)].sort((a, b) => a.title.localeCompare(b.title));
  const galleries = products.map((product) =>
    product.media
      .filter(isImage)
      .sort((a, b) => a.position - b.position)
      .flatMap((item) => (item.url ? [item.url] : [])),
  );
  const ordered: string[] = [];
  const longest = Math.max(0, ...galleries.map((gallery) => gallery.length));
  for (let position = 0; position < longest; position += 1) {
    for (const gallery of galleries) {
      const url = gallery[position];
      if (url) {
        ordered.push(url);
      }
    }
  }
  for (const image of imagesOf(input)) {
    if (image.owner !== 'Product' && image.url) {
      ordered.push(image.url);
    }
  }
  return [...new Set(ordered)].slice(0, limit);
}

/** A store needs a few measured images before "far below its typical sharpness" means anything. */
const BLUR_MIN_IMAGES = 8;
/** Blurry: below a quarter of the store's median sharpness and soft in absolute terms… */
const BLUR_SHARE = 0.25;
const BLUR_CEILING = 60;
/** …or, with too few images to compare, clearly blurry on its own. */
const BLUR_FLOOR = 15;
/** Flat images (placeholders, plain colours) have no edges to judge. */
const FLAT_CONTRAST = 10;
/** Near-identical: at most this many of 64 hash bits differ… */
const HASH_DISTANCE = 4;
/** …and no 4×4 colour cell differs more (colour variants of one photo setup do). */
const COLOR_DISTANCE = 24;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

interface Measured {
  image: ImageRef;
  signals: ImageAnalysis;
}

const measured = (input: StoreAuditInput): Measured[] =>
  imagesOf(input).flatMap((image) => {
    const signals = image.url ? input.imageSignals[image.url] : undefined;
    return signals ? [{ image, signals }] : [];
  });

/** The sharpness under which an image counts as blurry in this store; null when not judged. */
const blurLimits = new WeakMap<StoreAuditInput, { limit: number; median: number | null }>();
function blurLimit(input: StoreAuditInput): { limit: number; median: number | null } {
  const cached = blurLimits.get(input);
  if (cached) {
    return cached;
  }
  const scores = measured(input).flatMap(({ signals }) =>
    signals.sharpness !== null && signals.contrast >= FLAT_CONTRAST ? [signals.sharpness] : [],
  );
  const typical = scores.length >= BLUR_MIN_IMAGES ? median(scores) : null;
  const result = {
    limit: typical === null ? BLUR_FLOOR : Math.min(BLUR_CEILING, typical * BLUR_SHARE),
    median: typical,
  };
  blurLimits.set(input, result);
  return result;
}

export const imageBlurry = imageRule({
  id: 'content.media.blurry',
  severity: 'LOW',
  findingType: 'WARNING',
  confidence: 0.6,
  title: 'Image looks blurry',
  description:
    'A downloaded copy of the image has far fewer crisp edges than the store’s other images — usually an out-of-focus photo or a small file stretched up. Plain studio shots can score low too, so it is a hint to look, not proof.',
  recommendation: 'Look at the image at full size; replace it with a sharp, high-resolution photo.',
  options: noOptions,
  appliesTo: (image, input) => {
    const signals = image.url ? input.imageSignals[image.url] : undefined;
    return signals !== undefined && signals.sharpness !== null && signals.contrast >= FLAT_CONTRAST;
  },
  check: (image, input) => {
    const sharpness = image.url ? input.imageSignals[image.url]?.sharpness : null;
    const { limit, median: typical } = blurLimit(input);
    return typeof sharpness === 'number' && sharpness < limit
      ? `Sharpness ${Math.round(sharpness)}${typical === null ? '' : ` (store median ${Math.round(typical)})`}`
      : null;
  },
});

function hashDistance(a: string, b: string): number {
  let bits = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (bits > 0n) {
    count += Number(bits & 1n);
    bits >>= 1n;
  }
  return count;
}

function colorDistance(a: readonly number[], b: readonly number[]): number {
  let largest = 0;
  for (let cell = 0; cell + 2 < Math.min(a.length, b.length); cell += 3) {
    largest = Math.max(
      largest,
      Math.hypot(
        (a[cell] ?? 0) - (b[cell] ?? 0),
        (a[cell + 1] ?? 0) - (b[cell + 1] ?? 0),
        (a[cell + 2] ?? 0) - (b[cell + 2] ?? 0),
      ),
    );
  }
  return largest;
}

const sameImage = (a: ImageAnalysis, b: ImageAnalysis): boolean =>
  /^[0-9a-f]{16}$/.test(a.hash) &&
  /^[0-9a-f]{16}$/.test(b.hash) &&
  hashDistance(a.hash, b.hash) <= HASH_DISTANCE &&
  colorDistance(a.colors, b.colors) <= COLOR_DISTANCE;

/** Groups of near-identical measured product images (each group has at least two). */
const imageGroups = new WeakMap<StoreAuditInput, Measured[][]>();
function duplicateGroups(input: StoreAuditInput): Measured[][] {
  const cached = imageGroups.get(input);
  if (cached) {
    return cached;
  }
  const items = measured(input).filter(({ image }) => image.owner === 'Product');
  const parent = items.map((_, index) => index);
  const root = (index: number): number => {
    let current = index;
    while (parent[current] !== current) {
      current = parent[current] ?? current;
    }
    return current;
  };
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i];
      const b = items[j];
      if (a && b && sameImage(a.signals, b.signals)) {
        parent[root(j)] = root(i);
      }
    }
  }
  const groups = new Map<number, Measured[]>();
  items.forEach((item, index) => {
    const group = groups.get(root(index)) ?? [];
    group.push(item);
    groups.set(root(index), group);
  });
  const result = [...groups.values()].filter((group) => group.length > 1);
  imageGroups.set(input, result);
  return result;
}

const anchorOf = (group: readonly Measured[]): string =>
  [...group.map(({ image }) => image.key)].sort()[0] ?? '';

export const imageDuplicateAcrossProducts = defineRule<StoreAuditInput>({
  ...media,
  id: 'content.media.duplicate_across_products',
  severity: 'LOW',
  findingType: 'WARNING',
  scope: 'GROUP',
  confidence: 0.8,
  title: 'Same picture on different products',
  description:
    'Different products show a near-identical picture — often a copy-paste slip, or a placeholder never replaced. Colour variants photographed the same way are told apart by colour.',
  recommendation: 'Give each product its own photos; replace placeholders.',
  evaluate(input) {
    const products = measured(input).filter(({ image }) => image.owner === 'Product');
    const findings = duplicateGroups(input).flatMap((group): Finding[] => {
      const owners = new Map(group.map(({ image }) => [image.ownerId, image.ownerTitle]));
      return owners.size > 1
        ? [
            {
              entityKey: `duplicate-image:${anchorOf(group)}`,
              detail: `The same picture on ${owners.size} products`,
              evidence: [
                evidenceList('Products', [...owners.values()]),
                ...(group[0]?.image.url
                  ? [{ kind: 'url' as const, label: 'Picture', url: group[0].image.url }]
                  : []),
              ],
            },
          ]
        : [];
    });
    return {
      applicable: products.length,
      // Any measured image could anchor a group: those no longer in one count as fixed.
      checked: products.map(({ image }) => `duplicate-image:${image.key}`),
      findings,
    };
  },
});

export const imageDuplicateInGallery = defineRule<StoreAuditInput>({
  ...media,
  id: 'content.media.duplicate_in_gallery',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'PRODUCT',
  title: 'Product gallery repeats a picture',
  description: 'The product’s gallery shows the same picture more than once.',
  recommendation: 'Remove the repeated image, or replace it with another angle or detail shot.',
  evaluate(input) {
    const byProduct = new Map<string, Measured[]>();
    for (const item of measured(input)) {
      if (item.image.owner === 'Product') {
        const list = byProduct.get(item.image.ownerId) ?? [];
        list.push(item);
        byProduct.set(item.image.ownerId, list);
      }
    }
    const judged = [...byProduct].filter(([, items]) => items.length > 1);
    const findings = judged.flatMap(([productId, items]): Finding[] => {
      const repeats = items.filter((item, index) =>
        items.some((other, before) => before < index && sameImage(item.signals, other.signals)),
      );
      const first = items[0]?.image;
      return repeats.length > 0 && first
        ? [
            {
              entityKey: productId,
              pageUrl: first.pageUrl,
              title: `Product gallery repeats a picture — ${first.ownerTitle}`,
              detail: `${repeats.length} repeated image${repeats.length === 1 ? '' : 's'} of ${items.length} measured`,
              evidence: [
                evidenceList(
                  'Repeated images',
                  repeats.flatMap(({ image }) => (image.url ? [image.url] : [])),
                ),
              ],
            },
          ]
        : [];
    });
    return { applicable: judged.length, checked: judged.map(([id]) => id), findings };
  },
});
