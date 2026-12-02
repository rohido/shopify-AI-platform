import { evidenceList } from '@qa/core';
import { z } from 'zod';
import { articleRule, duplicateRule } from '../factories.js';
import { collectionsByHandle, excerpt, isBlank, isLive, productsByHandle } from '../helpers.js';
import type { AuditArticle, StoreAuditInput } from '../types.js';
import { isPublishedCollection } from './collection-rules.js';

const blog = { category: 'BLOG' } as const;
const NONE: [] = [];

/** Path of a link that points into the store (relative, or absolute on a store host). */
export function storePath(href: string, storeHosts: readonly string[]): string | null {
  const trimmed = href.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed);
    const internal =
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      storeHosts.includes(url.hostname.toLowerCase());
    return internal ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}

/** Optional locale prefix, then /products/<handle>, /collections/<handle>[/products/<handle>]. */
const STORE_RESOURCE =
  /^\/(?:[a-z]{2}(?:-[a-z]{2,4})?\/)?(products|collections)\/([^/?#]+)(?:\/products\/([^/?#]+))?/i;
/** Built-in collection routes that have no collection record. */
const VIRTUAL_COLLECTIONS = new Set(['all', 'vendors', 'types']);

const handleOf = (segment: string): string => {
  try {
    return decodeURIComponent(segment).toLowerCase();
  } catch {
    return segment.toLowerCase();
  }
};

/** Why a store link is broken, or null when its target exists and is visible. */
export function storeLinkProblem(input: StoreAuditInput, path: string): string | null {
  const match = STORE_RESOURCE.exec(path);
  if (!match) {
    return null;
  }
  const [, kind, first = '', nestedProduct] = match;
  const productHandle = kind?.toLowerCase() === 'products' ? first : nestedProduct;
  const collectionHandle = kind?.toLowerCase() === 'collections' ? first : undefined;
  if (collectionHandle && !VIRTUAL_COLLECTIONS.has(handleOf(collectionHandle))) {
    const target = collectionsByHandle(input).get(handleOf(collectionHandle));
    if (!target) {
      return 'Collection not found';
    }
    if (!isPublishedCollection(target)) {
      return 'Collection is unpublished';
    }
  }
  if (productHandle) {
    const target = productsByHandle(input).get(handleOf(productHandle));
    if (!target) {
      return 'Product not found';
    }
    if (!isLive(target)) {
      return `Product is ${target.status.toLowerCase()}`;
    }
  }
  return null;
}

export const brokenLinksOf = (input: StoreAuditInput, article: AuditArticle) =>
  article.body.links.flatMap((link) => {
    const path = storePath(link.href, input.storeHosts);
    const problem = path ? storeLinkProblem(input, path) : null;
    return problem ? [{ href: link.href, text: link.text, problem }] : [];
  });

export const internalLinkCount = (input: StoreAuditInput, article: AuditArticle): number =>
  article.body.links.filter((link) => storePath(link.href, input.storeHosts) !== null).length;

export const articleBodyMissing = articleRule({
  ...blog,
  id: 'content.article.body_missing',
  severity: 'HIGH',
  findingType: 'DEFECT',
  title: 'Published article has no content',
  description:
    'An empty published article is a dead end for readers and a thin page for search engines.',
  recommendation: 'Write the article or unpublish it.',
  check: (article) => (article.body.wordCount === 0 ? { evidence: NONE } : null),
});

export const articleBodyShort = articleRule({
  ...blog,
  id: 'content.article.body_short',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Article is very short',
  description: 'Very short articles rarely answer the reader’s question and tend to rank poorly.',
  recommendation: 'Expand the article with useful detail, examples and links to relevant products.',
  options: z.object({ minWords: z.number().int().min(1).max(10_000).default(300) }),
  check: (article, _input, { minWords }) =>
    article.body.wordCount > 0 && article.body.wordCount < minWords
      ? {
          detail: `${article.body.wordCount} words (minimum ${minWords})`,
          evidence: [
            { kind: 'text', label: 'Start of article', value: excerpt(article.body.text) },
          ],
        }
      : null,
});

export const articleTitleDuplicate = duplicateRule({
  ...blog,
  id: 'content.article.title_duplicate',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Articles share the same title',
  description: 'Articles with the same title compete in search results and confuse readers.',
  recommendation: 'Give each article a distinct title, or merge them.',
  keyPrefix: 'article-title',
  label: 'title',
  noun: 'articles',
  items: (input) => input.articles.filter((article) => article.isPublished),
  value: (article) => article.title,
  columns: ['Article', 'Blog', 'Handle'],
  row: (article) => [article.title, article.blogTitle, article.handle],
});

export const articleImageMissing = articleRule({
  ...blog,
  id: 'content.article.image_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Article has no featured image',
  description: 'Blog listings, social shares and search results use the featured image.',
  recommendation: 'Add a featured image that represents the article.',
  check: (article) => (isBlank(article.imageUrl) ? { evidence: NONE } : null),
});

export const articleAuthorMissing = articleRule({
  ...blog,
  id: 'content.article.author_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Article has no author',
  description: 'A named author builds trust and supports expertise signals for search engines.',
  recommendation: 'Set the article author.',
  check: (article) => (isBlank(article.author) ? { evidence: NONE } : null),
});

export const articleDateMissing = articleRule({
  ...blog,
  id: 'content.article.date_missing',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Published article has no publication date',
  description: 'Readers and search engines use the publication date to judge freshness.',
  recommendation: 'Set the publication date.',
  check: (article) => (article.publishedAt === null ? { evidence: NONE } : null),
});

export const articleSeoMissing = articleRule({
  ...blog,
  id: 'content.article.seo_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Article search listing not customised',
  description:
    'Without an SEO title and description the platform falls back to the article title and excerpt.',
  recommendation: 'Write an SEO title and meta description for the article.',
  check: (article) => {
    const missing = [
      isBlank(article.seoTitle) ? 'SEO title' : null,
      isBlank(article.seoDescription) ? 'SEO description' : null,
    ].filter((label): label is string => label !== null);
    return missing.length === 0
      ? null
      : { detail: `Missing ${missing.join(' and ')}`, evidence: NONE };
  },
});

export const articleExcerptMissing = articleRule({
  ...blog,
  id: 'content.article.excerpt_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Article has no excerpt',
  description: 'Blog listings show the excerpt; without one themes cut the body text mid-sentence.',
  recommendation: 'Write a one- or two-sentence excerpt.',
  check: (article) => (isBlank(article.summary) ? { evidence: NONE } : null),
});

export const articleImageAltMissing = articleRule({
  ...blog,
  id: 'content.article.image_alt_missing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Article images without alt text',
  description:
    'Screen-reader users and search engines can’t understand images without alt text. An empty alt (alt="") marks a decorative image and is fine.',
  recommendation: 'Describe each meaningful image in its alt text.',
  check: (article) => {
    const missing = [
      ...(!isBlank(article.imageUrl) && isBlank(article.imageAlt)
        ? [`Featured image: ${article.imageUrl}`]
        : []),
      ...article.body.images
        .filter((image) => image.alt === null)
        .map((image) => image.src ?? '(image without src)'),
    ];
    return missing.length === 0
      ? null
      : {
          detail: `${missing.length} image${missing.length === 1 ? '' : 's'}`,
          evidence: [evidenceList('Images without alt', missing)],
        };
  },
});

export const articleHeadingHierarchy = articleRule({
  ...blog,
  id: 'content.article.heading_hierarchy',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Article headings skip levels',
  description:
    'The theme already renders the article title as the H1. Extra H1s or skipped levels (H2 → H4) make the outline hard to follow for screen readers and search engines.',
  recommendation: 'Use H2 for sections and H3 for sub-sections, without skipping levels.',
  check: (article) => {
    const problems: string[] = [];
    let previous = 1;
    for (const heading of article.body.headings) {
      if (heading.level === 1) {
        problems.push(`Extra H1 “${excerpt(heading.text, 60)}”`);
      } else if (heading.level > previous + 1) {
        problems.push(`H${previous} → H${heading.level} “${excerpt(heading.text, 60)}”`);
      }
      previous = heading.level;
    }
    return problems.length === 0
      ? null
      : { detail: problems[0], evidence: [evidenceList('Heading problems', problems)] };
  },
});

export const articleBrokenStoreLinks = articleRule({
  ...blog,
  id: 'content.article.broken_store_links',
  severity: 'MEDIUM',
  findingType: 'DEFECT',
  title: 'Article links to missing or hidden products/collections',
  description:
    'Links to products or collections that don’t exist, are drafts/archived or unpublished send readers to an error page or a dead end.',
  recommendation: 'Update the links to live products and collections, or remove them.',
  check: (article, input) => {
    const broken = brokenLinksOf(input, article);
    return broken.length === 0
      ? null
      : {
          detail: `${broken.length} broken link${broken.length === 1 ? '' : 's'}`,
          evidence: [
            {
              kind: 'table',
              label: 'Broken store links',
              columns: ['Link', 'Text', 'Problem'],
              rows: broken.map((link) => [link.href, link.text || '—', link.problem]),
            },
          ],
        };
  },
});

/** Articles shorter than this are announcements more than guides: no next step expected. */
const COMMERCIAL_MIN_WORDS = 150;

export const articleNoCommercialLinks = articleRule({
  ...blog,
  id: 'content.article.no_commercial_links',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Article links to no product or collection',
  description:
    'The article never links to something readers can buy, so interested readers have no next step (P8-03).',
  recommendation: 'Link the products or collections the article talks about.',
  check: (article, input) => {
    if (article.body.wordCount < COMMERCIAL_MIN_WORDS) {
      return null;
    }
    const commercial = article.body.links.some((link) => {
      const path = storePath(link.href, input.storeHosts);
      return path !== null && STORE_RESOURCE.test(path);
    });
    return commercial
      ? null
      : {
          detail: `${article.body.wordCount} words, ${article.body.links.length} link${article.body.links.length === 1 ? '' : 's'}, none to a product or collection`,
          evidence: NONE,
        };
  },
});
