import { evidenceList } from '@qa/core';
import { z } from 'zod';
import { shortHash } from '../../rules/helpers.js';
import type { Finding } from '../../types.js';
import { defineRule } from '../../types.js';
import {
  conditionText,
  deadConditions,
  expectedFor,
  isAutomated,
} from '../collection-conditions.js';
import { collectionRule, duplicateRule, summaryRule } from '../factories.js';
import { isBlank, isLive, isPurchasable, valueKey } from '../helpers.js';
import type { AuditCollection, AuditProduct, StoreAuditInput } from '../types.js';

const collection = { category: 'COLLECTION' } as const;

/** Visible somewhere: published to at least one sales channel. */
export const isPublishedCollection = (item: AuditCollection): boolean =>
  item.publications.some((publication) => publication.isPublished);

const membersOf = (input: StoreAuditInput, item: AuditCollection): AuditProduct[] => {
  const products = new Map(input.products.map((product) => [product.externalId, product]));
  return item.productExternalIds.flatMap((id) => {
    const product = products.get(id);
    return product ? [product] : [];
  });
};

/** A shopper can buy it: live, and at least one variant purchasable. */
export const isAvailable = (input: StoreAuditInput, product: AuditProduct): boolean =>
  isLive(product) && product.variants.some((variant) => isPurchasable(input, variant));

export const collectionEmpty = collectionRule({
  ...collection,
  id: 'content.collection.empty',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Collection has no products',
  description:
    'An empty collection shows shoppers a dead end. Unpublished empty collections are reported for information only.',
  recommendation: 'Add products (or fix the automated conditions), or unpublish the collection.',
  check: (item) => {
    if (item.productExternalIds.length > 0) {
      return null;
    }
    return isPublishedCollection(item)
      ? { evidence: [] }
      : { severity: 'INFO', findingType: 'INFO', detail: 'Not published', evidence: [] };
  },
});

export const collectionAllUnavailable = collectionRule({
  ...collection,
  id: 'content.collection.all_unavailable',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Every product in the collection is unavailable',
  description:
    'All member products are drafts, archived or out of stock, so the collection page offers nothing to buy.',
  recommendation: 'Restock or add available products, or hide the collection until it has stock.',
  appliesTo: (item) => isPublishedCollection(item) && item.productExternalIds.length > 0,
  check: (item, input) => {
    const members = membersOf(input, item);
    if (members.length === 0 || members.some((product) => isAvailable(input, product))) {
      return null;
    }
    return {
      detail: `${members.length} products, none available`,
      evidence: [
        evidenceList(
          'Unavailable products',
          members.map(
            (product) =>
              `${product.title} (${isLive(product) ? 'out of stock' : product.status.toLowerCase()})`,
          ),
        ),
      ],
    };
  },
});

export const collectionImageMissing = collectionRule({
  ...collection,
  id: 'content.collection.image_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Collection has no image',
  description:
    'Themes, menus and social shares use the collection image; without one they fall back to a placeholder or nothing.',
  recommendation: 'Add a representative collection image.',
  appliesTo: isPublishedCollection,
  check: (item) => (isBlank(item.imageUrl) ? { evidence: [] } : null),
});

export const collectionDescriptionMissing = collectionRule({
  ...collection,
  id: 'content.collection.description_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Collection has no description',
  description:
    'A short introduction helps shoppers and gives search engines context for the collection page.',
  recommendation: 'Write a short description of what the collection contains and who it is for.',
  appliesTo: isPublishedCollection,
  check: (item) => (item.description.wordCount === 0 ? { evidence: [] } : null),
});

export const collectionSeoMissing = collectionRule({
  ...collection,
  id: 'content.collection.seo_missing',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Collection search listing not customised',
  description:
    'Without an SEO title and description the platform falls back to the collection title and description.',
  recommendation: 'Write an SEO title and meta description targeting what shoppers search for.',
  appliesTo: isPublishedCollection,
  check: (item) => {
    const missing = [
      isBlank(item.seoTitle) ? 'SEO title' : null,
      isBlank(item.seoDescription) ? 'SEO description' : null,
    ].filter((label): label is string => label !== null);
    return missing.length === 0
      ? null
      : { detail: `Missing ${missing.join(' and ')}`, evidence: [] };
  },
});

export const collectionTitleDuplicate = duplicateRule({
  ...collection,
  id: 'content.collection.title_duplicate',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Collections share the same title',
  description:
    'Collections with the same title confuse navigation and compete in search results — often a leftover copy.',
  recommendation: 'Merge the collections or give each a distinct title.',
  keyPrefix: 'collection-title',
  label: 'title',
  noun: 'collections',
  items: (input) => input.collections,
  value: (item) => item.title,
  columns: ['Collection', 'Handle', 'Products', 'Published'],
  row: (item) => [
    item.title,
    item.handle,
    String(item.productExternalIds.length),
    isPublishedCollection(item) ? 'yes' : 'no',
  ],
});

const jaccard = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => {
  let shared = 0;
  for (const id of a) {
    if (b.has(id)) {
      shared += 1;
    }
  }
  return shared / (a.size + b.size - shared);
};

export const collectionOverlap = defineRule<
  StoreAuditInput,
  { threshold: number; minProducts: number }
>({
  ...collection,
  module: 'CONTENT',
  id: 'content.collection.overlap',
  severity: 'LOW',
  findingType: 'WARNING',
  scope: 'GROUP',
  title: 'Collections with nearly the same products',
  description:
    'Two collections sharing almost all their products split traffic and look like duplicates to shoppers and search engines.',
  recommendation:
    'Merge the collections, or make their purpose (and membership) clearly different.',
  options: z.object({
    threshold: z.number().min(0.5).max(1).default(0.9),
    minProducts: z.number().int().min(2).max(1000).default(3),
  }),
  evaluate(input, { threshold, minProducts }) {
    const candidates = input.collections
      .filter((item) => item.productExternalIds.length >= minProducts)
      .map((item) => ({ item, members: new Set(item.productExternalIds) }))
      .sort((a, b) => a.members.size - b.members.size);
    const findings: Finding[] = [];
    const involved = new Set<string>();
    for (let i = 0; i < candidates.length; i += 1) {
      const a = candidates[i];
      for (let j = i + 1; a && j < candidates.length; j += 1) {
        const b = candidates[j];
        // Jaccard ≤ |small| / |large|: once sizes diverge enough, no later pair can match.
        if (!b || a.members.size / b.members.size < threshold) {
          break;
        }
        const similarity = jaccard(a.members, b.members);
        if (similarity < threshold) {
          continue;
        }
        const ids = [a.item.externalId, b.item.externalId].sort();
        involved.add(a.item.externalId).add(b.item.externalId);
        findings.push({
          entityKey: `collection-overlap:${shortHash(ids.join('|'))}`,
          title: `“${a.item.title}” and “${b.item.title}” share ${Math.round(similarity * 100)}% of their products`,
          detail: `${Math.round(similarity * 100)}% overlap`,
          evidence: [
            {
              kind: 'table',
              label: 'Collections',
              columns: ['Collection', 'Handle', 'Products'],
              rows: [a.item, b.item].map((item) => [
                item.title,
                item.handle,
                String(item.productExternalIds.length),
              ]),
            },
          ],
        });
      }
    }
    return { applicable: candidates.length, failed: involved.size, findings };
  },
});

export const collectionsUnpublished = summaryRule({
  ...collection,
  id: 'content.collection.unpublished',
  severity: 'INFO',
  findingType: 'INFO',
  title: 'Collections not published to any channel',
  description:
    'Hidden collections are often intentional (discount or app collections). Listed so forgotten ones can be published or removed.',
  recommendation: 'Publish collections meant for shoppers; delete ones nobody uses.',
  listLabel: 'Collections',
  collect: (input) => ({
    considered: input.collections.length,
    affected: input.collections
      .filter((item) => !isPublishedCollection(item))
      .map((item) => item.title),
  }),
  summarize: (affected, considered) => `${affected} of ${considered} collections are not published`,
});

export const productsUncovered = summaryRule({
  ...collection,
  id: 'content.collection.products_uncovered',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  title: 'Live products that are in no collection',
  description:
    'Products outside every collection can only be found through search or direct links. Not every product needs a collection — exclude intentional ones by tag.',
  recommendation: 'Add the products to the relevant collections.',
  options: z.object({
    ignoreTags: z.array(z.string().trim().min(1).max(255)).max(50).default([]),
  }),
  listLabel: 'Products',
  collect: (input, { ignoreTags }) => {
    const ignored = new Set(ignoreTags.map(valueKey));
    const live = input.products.filter(
      (product) => isLive(product) && !product.tags.some((tag) => ignored.has(valueKey(tag))),
    );
    return {
      considered: live.length,
      affected: live
        .filter((product) => product.collectionIds.length === 0)
        .map((product) => product.title),
    };
  },
  summarize: (affected, considered) =>
    `${affected} of ${considered} live products are in no collection`,
});

// ---------- automated collections, evaluated from their sources (P8-02) ----------

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

export const collectionConditionMatchesNothing = collectionRule({
  ...collection,
  id: 'content.collection.condition_matches_nothing',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Collection condition matches no product',
  description:
    'A condition of this automated collection names a tag, type, vendor or title that no product in the store has — usually a typo, so the products it was meant for never join.',
  recommendation:
    'Correct the condition (or the products’ values) so the collection selects the products it was made for.',
  appliesTo: (item) => isAutomated(item),
  check: (item, input) => {
    const dead = deadConditions(item, input);
    const [first] = dead;
    if (!first) {
      return null;
    }
    return {
      detail:
        dead.length === 1
          ? `${conditionText(first.condition, first.value)} matches no product${first.suggestion ? ` — did you mean “${first.suggestion.value}”?` : ''}`
          : `${dead.length} conditions match no product`,
      evidence: [
        {
          kind: 'table',
          label: 'Conditions',
          columns: ['Condition', 'Products matching', 'Closest existing value'],
          rows: dead.map(({ condition, value, suggestion }) => [
            conditionText(condition, value),
            '0',
            suggestion ? `${suggestion.value} (${plural(suggestion.products, 'product')})` : '—',
          ]),
        },
      ],
    };
  },
});

export const collectionMembershipMismatch = collectionRule({
  ...collection,
  id: 'content.collection.membership_mismatch',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  confidence: 0.7,
  title: 'Collection members differ from its conditions',
  description:
    'Working out this automated collection’s conditions on the synced catalogue selects different products than the store reports as members. Right after product edits the store may still be updating the collection; otherwise a condition doesn’t do what it seems to.',
  recommendation:
    'Check the listed products against the conditions; if products were edited just before the audit, sync again later.',
  // Only collections whose every source and condition can be worked out here are judged.
  appliesTo: (item, input) => isAutomated(item) && expectedFor(input, item) !== null,
  check: (item, input) => {
    const expected = expectedFor(input, item);
    if (!expected) {
      return null;
    }
    const actual = new Set(item.productExternalIds);
    const missing = [...expected].filter((id) => !actual.has(id));
    const extra = [...actual].filter((id) => !expected.has(id));
    if (missing.length === 0 && extra.length === 0) {
      return null;
    }
    const titles = new Map(input.products.map((product) => [product.externalId, product.title]));
    const named = (ids: string[]) => ids.map((id) => titles.get(id) ?? id);
    const conditions = (item.sources ?? []).flatMap((source) =>
      source.kind === 'CONDITIONS'
        ? source.conditions.map((condition) => conditionText(condition))
        : [],
    );
    return {
      detail: [
        missing.length > 0 ? `${plural(missing.length, 'matching product')} not in it` : null,
        extra.length > 0 ? `${plural(extra.length, 'member')} not matching` : null,
      ]
        .filter(Boolean)
        .join(', '),
      evidence: [
        ...(missing.length > 0
          ? [evidenceList('Match the conditions but aren’t members', named(missing))]
          : []),
        ...(extra.length > 0
          ? [evidenceList('Members that don’t match the conditions', named(extra))]
          : []),
        ...(conditions.length > 0 ? [evidenceList('Conditions', conditions)] : []),
      ],
    };
  },
});
