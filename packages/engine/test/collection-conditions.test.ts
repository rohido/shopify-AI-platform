import type { CollectionCondition, CollectionConditionsSource, CollectionSource } from '@qa/core';
import { describe, expect, it } from 'vitest';
import * as C from '../src/content/rules/collection-rules.js';
import {
  collectionFacts,
  conditionText,
  expectedMembers,
  notEvaluableBecause,
} from '../src/index.js';
import { collection, product, runContent, storeInput, variant } from './content-builders.js';

const condition = (
  field: CollectionCondition['field'],
  relation: string,
  values: string[],
  matchType: 'ALL' | 'ANY' = 'ANY',
): CollectionCondition => ({
  field,
  platformType: field ?? 'MetafieldBoolean',
  relation,
  values,
  matchType,
});

function source(overrides: Partial<CollectionConditionsSource> = {}): CollectionConditionsSource {
  return {
    kind: 'CONDITIONS',
    externalId: 'gid://shopify/CollectionSource/1',
    targetsVariants: false,
    matchType: 'ALL',
    conditions: [],
    includedProductIds: [],
    exclusion: { matchType: 'ANY', conditions: [], collectionIds: [], productIds: [] },
    selectionsComplete: true,
    ...overrides,
  };
}

const automated = (sources: CollectionSource[], members: string[] = []) =>
  collection({ collectionType: 'SMART', sources, productExternalIds: members });

// A catalogue with tags, vendors, titles and variants that differ in price and stock.
const shirt = product({ title: 'Summer Shirt', tags: ['Sale', 'summer'], vendor: 'Acme Co.' });
const dress = product({ title: 'Linen Dress', tags: ['summer'], vendor: 'Brightwear' });
const scarf = product({
  title: 'Winter Scarf',
  tags: ['winter'],
  vendor: 'Brightwear',
  variants: [
    variant({ title: 'Small', price: '10.00', inventoryQuantity: 5 }),
    variant({ title: 'Large', price: '30.00', inventoryQuantity: 0, compareAtPrice: '40.00' }),
  ],
});
const PRODUCTS = [shirt, dress, scarf];
const ids = (...items: { externalId: string }[]) => items.map((item) => item.externalId);
const expected = (target: ReturnType<typeof automated>, others = [target]) =>
  [
    ...(expectedMembers(target, storeInput({ products: PRODUCTS, collections: others })) ?? []),
  ].sort();

describe('automated collections evaluated from their sources (P8-02)', () => {
  it('match text the way the store does: ignoring case and repeated spaces', () => {
    const sale = automated([
      source({ conditions: [condition('PRODUCT_TAG', 'TAGGED_WITH', ['sale'])] }),
    ]);
    expect(expected(sale)).toEqual(ids(shirt));
    const titled = automated([
      source({
        matchType: 'ANY',
        conditions: [
          condition('PRODUCT_TITLE', 'STARTS_WITH', ['linen  ']),
          condition('PRODUCT_TITLE', 'ENDS_WITH', ['SCARF']),
        ],
      }),
    ]);
    expect(expected(titled)).toEqual(ids(dress, scarf).sort());
    const notSummer = automated([
      source({ conditions: [condition('PRODUCT_TAG', 'NOT_TAGGED_WITH', ['summer'])] }),
    ]);
    expect(expected(notSummer)).toEqual(ids(scarf));
  });

  it('need one variant to satisfy all conditions of a source', () => {
    // The scarf's Small is in stock but cheap, its Large pricey but sold out: no single variant
    // qualifies. The shirt's and dress's one variant (25.00, 10 in stock) does.
    const pricyInStock = automated([
      source({
        conditions: [
          condition('VARIANT_PRICE', 'GREATER_THAN', ['20']),
          condition('VARIANT_INVENTORY', 'GREATER_THAN', ['0']),
        ],
      }),
    ]);
    expect(expected(pricyInStock)).toEqual(ids(shirt, dress).sort());
    const reduced = automated([
      source({ conditions: [condition('VARIANT_COMPARE_AT_PRICE', 'IS_SET', [])] }),
    ]);
    expect(expected(reduced)).toEqual(ids(scarf));
  });

  it('add manual selections and sub-collections, then apply exclusions', () => {
    const winter = automated([source({ includedProductIds: ids(scarf) })], ids(scarf));
    const mixed = automated([
      source({
        conditions: [condition('PRODUCT_TAG', 'TAGGED_WITH', ['summer'])],
        includedProductIds: ids(scarf),
        exclusion: {
          matchType: 'ANY',
          conditions: [condition('PRODUCT_VENDOR', 'EQUALS', ['acme co.'])],
          collectionIds: [],
          productIds: [],
        },
      }),
    ]);
    expect(expected(mixed)).toEqual(ids(dress, scarf).sort());
    const nested = automated([
      {
        kind: 'SUB_COLLECTIONS',
        externalId: 'gid://shopify/CollectionSource/2',
        collectionIds: [winter.externalId],
      },
      source({
        conditions: [condition('PRODUCT_TAG', 'TAGGED_WITH', ['summer'])],
        exclusion: {
          matchType: 'ANY',
          conditions: [],
          collectionIds: [winter.externalId],
          productIds: ids(dress),
        },
      }),
    ]);
    expect(expected(nested, [nested, winter])).toEqual(ids(shirt, scarf).sort());
  });

  it('give up, with the reason, on sources it cannot model', () => {
    const metafield = automated([
      source({ conditions: [{ ...condition(null, 'EQUALS', ['x']), relation: null }] }),
    ]);
    expect(expectedMembers(metafield, storeInput({ products: PRODUCTS }))).toBeNull();
    expect(notEvaluableBecause(metafield, new Map())).toBe('has a MetafieldBoolean condition');
    const partial = automated([
      source({ selectionsComplete: false, includedProductIds: ids(shirt) }),
    ]);
    expect(notEvaluableBecause(partial, new Map())).toBe(
      'has more manual selections than were read',
    );
    const foreign = automated([
      {
        kind: 'UNKNOWN',
        externalId: 'gid://shopify/CollectionSource/9',
        platformType: 'CollectionStorefrontSlotSource',
      },
    ]);
    expect(notEvaluableBecause(foreign, new Map())).toBe(
      'uses a CollectionStorefrontSlotSource source',
    );
    expect(conditionText(condition('VARIANT_PRICE', 'GREATER_THAN', ['20']))).toBe(
      'Price is greater than “20”',
    );
  });

  it('flag condition values no product has, suggesting the closest existing one', () => {
    const typo = automated([
      source({
        matchType: 'ANY',
        conditions: [
          condition('PRODUCT_TAG', 'TAGGED_WITH', ['sumer', 'winter']),
          condition('PRODUCT_VENDOR', 'EQUALS', ['ACME CO']),
          condition('PRODUCT_TITLE', 'CONTAINS', ['velvet']),
          // Negative conditions matching nothing aren't typos (every product has the value).
          condition('PRODUCT_TAG', 'NOT_TAGGED_WITH', ['nonexistent']),
        ],
      }),
    ]);
    const data = storeInput({ products: PRODUCTS, collections: [typo] });
    const findings = runContent(C.collectionConditionMatchesNothing, data).findings;
    expect(findings.map((finding) => finding.detail)).toEqual(['3 conditions match no product']);
    // Evidence: the collection record first, then the conditions.
    expect(findings[0]?.evidence[1]).toMatchObject({
      rows: [
        ['Product tag is “sumer”', '0', 'summer (2 products)'],
        ['Product vendor is equal to “ACME CO”', '0', 'Acme Co. (1 product)'],
        ['Product title contains “velvet”', '0', '—'],
      ],
    });
    // A manual collection has no conditions to judge.
    const manual = storeInput({ products: PRODUCTS, collections: [collection()] });
    expect(runContent(C.collectionConditionMatchesNothing, manual).execution?.applicable).toBe(0);
  });

  it('compare the members with what the conditions select', () => {
    const sale = automated(
      [source({ conditions: [condition('PRODUCT_TAG', 'TAGGED_WITH', ['summer'])] })],
      ids(shirt, scarf), // dress is missing, scarf shouldn't be there
    );
    const clean = automated(
      [source({ conditions: [condition('PRODUCT_TAG', 'TAGGED_WITH', ['winter'])] })],
      ids(scarf),
    );
    const unknown = automated([
      source({ conditions: [{ ...condition(null, 'EQUALS', ['x']), relation: null }] }),
    ]);
    const data = storeInput({ products: PRODUCTS, collections: [sale, clean, unknown] });
    const { findings, execution } = runContent(C.collectionMembershipMismatch, data);
    expect(
      findings.map((finding) => [finding.entityKey, finding.detail, finding.confidence]),
    ).toEqual([
      [sale.externalId, '1 matching product not in it, 1 member not matching', undefined],
    ]);
    expect(findings[0]?.evidence.slice(1, 3)).toMatchObject([
      { label: 'Match the conditions but aren’t members', items: ['Linen Dress'] },
      { label: 'Members that don’t match the conditions', items: ['Winter Scarf'] },
    ]);
    // Only collections that can be worked out are judged (and can later count as fixed).
    expect(execution?.applicable).toBe(2);
    expect(collectionFacts(data)).toMatchObject({ membershipChecked: 2, membershipNotChecked: 1 });
  });
});
