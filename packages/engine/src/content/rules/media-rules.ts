import { evidenceList } from '@qa/core';
import { z } from 'zod';
import type { Finding, Rule } from '../../types.js';
import { defineRule } from '../../types.js';
import { productRule } from '../factories.js';
import { isBlank, isImage, liveProducts } from '../helpers.js';
import type { StoreAuditInput } from '../types.js';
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
