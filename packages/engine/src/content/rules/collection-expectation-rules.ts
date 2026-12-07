import {
  COLLECTION_EXPECTATION_CHECK_LABELS,
  type CollectionCondition,
  type CollectionExpectation,
  collectionExpectationsSchema,
  type ExpectationCondition,
  evidenceList,
} from '@qa/core';
import { z } from 'zod';
import { plural } from '../../rules/helpers.js';
import type { Finding } from '../../types.js';
import { defineRule } from '../../types.js';
import { closestOf, conditionText, matchesConditions } from '../collection-conditions.js';
import { collectionRecord, productLabels } from '../helpers.js';
import type { AuditCollection, AuditProduct, StoreAuditInput } from '../types.js';

/**
 * Membership expectations the merchant sets per collection (P8-06, PRD §6.6): “Shirts holds every
 * active product of type Shirt”, “Sale holds only products with a compare-at price”. They're
 * checked with the automated-collection evaluator (P8-02). Meant for manual collections, which
 * have no conditions of their own, but any collection can have them.
 */

const TITLE = 'Collection doesn’t hold the products you expect';

const toCondition = (condition: ExpectationCondition): CollectionCondition => ({
  field: condition.field,
  platformType: condition.field,
  relation: condition.relation,
  values: condition.value === '' ? [] : [condition.value],
  matchType: 'ANY',
});

/** “Every matching product: Product type is equal to “Shirt” and Price is less than “50””. */
export function describeExpectation(expectation: CollectionExpectation): string {
  const conditions = expectation.conditions
    .map((condition) => conditionText(toCondition(condition)))
    .join(expectation.match === 'ALL' ? ' and ' : ' or ');
  return `${COLLECTION_EXPECTATION_CHECK_LABELS[expectation.check]}: ${conditions}`;
}

/** A handle as typed or pasted: “Shirts”, “/collections/shirts” or the collection's URL. */
export function handleKey(value: string): string {
  const path = value.trim().toLowerCase().split(/[?#]/)[0] ?? '';
  const afterCollections = path.split('/collections/')[1];
  return (afterCollections ?? path).replace(/\/+$/, '').split('/')[0]?.trim() ?? '';
}

/** Drafts, archived and unlisted products never show in collections: only active ones count. */
const counts = (product: AuditProduct): boolean => product.status === 'ACTIVE';

/** Active products the expectations want in the collection but aren't, and members they exclude. */
function differenceOf(
  collection: AuditCollection,
  expectations: readonly CollectionExpectation[],
  input: StoreAuditInput,
): { missing: AuditProduct[]; extra: AuditProduct[] } {
  const members = new Set(collection.productExternalIds);
  const missing = new Map<string, AuditProduct>();
  const extra = new Map<string, AuditProduct>();
  for (const expectation of expectations) {
    const conditions = expectation.conditions.map(toCondition);
    for (const product of input.products.filter(counts)) {
      const matches = matchesConditions(conditions, expectation.match, product);
      const member = members.has(product.externalId);
      if (matches && !member && expectation.check !== 'ONLY') {
        missing.set(product.externalId, product);
      }
      if (!matches && member && expectation.check !== 'INCLUDE') {
        extra.set(product.externalId, product);
      }
    }
  }
  return { missing: [...missing.values()], extra: [...extra.values()] };
}

export const collectionExpectationMismatch = defineRule<
  StoreAuditInput,
  { expectations: CollectionExpectation[] }
>({
  module: 'CONTENT',
  category: 'COLLECTION',
  id: 'content.collection.expectation_mismatch',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  scope: 'COLLECTION',
  title: TITLE,
  description:
    'Checks collections against the membership rules you set in this check’s settings — for example “Shirts holds every product of type Shirt” or “Sale holds only products with a compare-at price” — and lists the products that are missing or don’t belong. Only active products count. Nothing is checked until you add an expectation.',
  recommendation:
    'Add the missing products and remove the ones that don’t belong — or make it an automated collection with these conditions so it stays right as products change.',
  options: z.object({
    expectations: collectionExpectationsSchema
      .default([])
      .meta({ editor: 'collection-expectations' }),
  }),
  evaluate(input, { expectations }) {
    const byHandle = new Map(input.collections.map((item) => [handleKey(item.handle), item]));
    const wanted = new Map<string, CollectionExpectation[]>();
    for (const expectation of expectations) {
      const key = handleKey(expectation.collection);
      wanted.set(key, [...(wanted.get(key) ?? []), expectation]);
    }
    const checked: string[] = [];
    const findings: Finding[] = [];
    for (const [key, list] of wanted) {
      const described = evidenceList('Expectations', list.map(describeExpectation));
      const item = byHandle.get(key);
      if (!item) {
        // A typo in the settings or a deleted collection: either way nothing was checked.
        const entityKey = `collection-handle:${key}`;
        const suggestion = closestOf(
          key,
          input.collections.map((collection) => collection.handle),
        );
        checked.push(entityKey);
        findings.push({
          entityKey,
          title: `Expected collection not found — ${key}`,
          detail: `No collection has the handle “${key}”${suggestion ? ` — did you mean “${suggestion}”?` : ''}`,
          evidence: [described],
        });
        continue;
      }
      checked.push(item.externalId);
      const { missing, extra } = differenceOf(item, list, input);
      if (missing.length === 0 && extra.length === 0) {
        continue;
      }
      const labels = productLabels(input);
      const titlesOf = (products: readonly AuditProduct[]) =>
        products.map((product) => labels.get(product.externalId) ?? product.handle);
      findings.push({
        entityKey: item.externalId,
        title: `${TITLE} — ${item.title}`,
        detail: [
          missing.length > 0 ? `${plural(missing.length, 'expected product')} missing` : null,
          extra.length > 0 ? `${plural(extra.length, 'member')} not expected` : null,
        ]
          .filter(Boolean)
          .join(', '),
        evidence: [
          collectionRecord(input, item),
          ...(missing.length > 0
            ? [evidenceList('Expected but not in the collection', titlesOf(missing))]
            : []),
          ...(extra.length > 0
            ? [evidenceList('In the collection but not expected', titlesOf(extra))]
            : []),
          described,
        ],
      });
    }
    return { applicable: checked.length, checked, findings };
  },
});
