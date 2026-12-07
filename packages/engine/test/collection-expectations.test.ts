import {
  type CollectionExpectation,
  collectionExpectationSchema,
  expectationConditionSchema,
} from '@qa/core';
import { describe, expect, it } from 'vitest';
import {
  handleKey,
  collectionExpectationMismatch as rule,
} from '../src/content/rules/collection-expectation-rules.js';
import type { AuditProduct } from '../src/index.js';
import { ruleCatalog } from '../src/index.js';
import {
  collection,
  product,
  productWithVariants,
  runContent,
  storeInput,
} from './content-builders.js';

const shirt = (title: string, extra: Partial<AuditProduct> = {}) =>
  product({ title, productType: 'Shirts', ...extra });

const byType = (
  check: CollectionExpectation['check'] = 'EXACT',
  collectionHandle = 'shirts',
): CollectionExpectation => ({
  collection: collectionHandle,
  check,
  match: 'ALL',
  conditions: [{ field: 'PRODUCT_TYPE', relation: 'EQUALS', value: 'shirts' }],
});

/** A manual “Shirts” collection holding a linen shirt, a scarf and a draft shirt. */
function shirtsStore() {
  const linen = shirt('Linen Shirt');
  const oxford = shirt('Oxford Shirt');
  const draft = shirt('Draft Shirt', { status: 'DRAFT' });
  const hidden = shirt('Hidden Shirt', { status: 'UNLISTED' });
  const scarf = product({ title: 'Wool Scarf', productType: 'Scarves' });
  const shirts = collection({
    handle: 'shirts',
    title: 'Shirts',
    productExternalIds: [linen.externalId, scarf.externalId, draft.externalId],
  });
  return {
    shirts,
    data: storeInput({
      products: [linen, oxford, draft, hidden, scarf],
      collections: [shirts],
    }),
  };
}

const listItems = (evidence: unknown[], label: string) =>
  evidence.flatMap((item) =>
    typeof item === 'object' &&
    item !== null &&
    'label' in item &&
    item.label === label &&
    'items' in item
      ? (item.items as string[])
      : [],
  );

describe('collection expectations (P8-06)', () => {
  it('lists active products missing from the collection and members that don’t belong', () => {
    const { shirts, data } = shirtsStore();
    const { findings, execution } = runContent(rule, data, { expectations: [byType()] });
    expect(findings).toHaveLength(1);
    const [finding] = findings;
    expect(finding?.entityKey).toBe(shirts.externalId);
    expect(finding?.title).toBe('Collection doesn’t hold the products you expect — Shirts');
    expect(finding?.detail).toBe('1 expected product missing, 1 member not expected');
    // Drafts and unlisted products never show in collections, so they don't count either way.
    expect(listItems(finding?.evidence ?? [], 'Expected but not in the collection')).toEqual([
      'Oxford Shirt',
    ]);
    expect(listItems(finding?.evidence ?? [], 'In the collection but not expected')).toEqual([
      'Wool Scarf',
    ]);
    expect(listItems(finding?.evidence ?? [], 'Expectations')).toEqual([
      'Exactly the matching products: Product type is equal to “shirts”',
    ]);
    expect(finding?.evidence[0]).toMatchObject({ kind: 'record', label: 'Collection' });
    expect(execution?.checked.has(shirts.externalId)).toBe(true);
  });

  it('checks only one direction when asked', () => {
    const { data } = shirtsStore();
    const include = runContent(rule, data, { expectations: [byType('INCLUDE')] });
    expect(include.findings[0]?.detail).toBe('1 expected product missing');
    const only = runContent(rule, data, { expectations: [byType('ONLY')] });
    expect(only.findings[0]?.detail).toBe('1 member not expected');
  });

  it('needs one variant to meet all conditions, or any condition with “any”', () => {
    const blueCheap = productWithVariants(['Blue', 'Red'], { title: 'Cheap Blue Tee' }, (index) =>
      index === 0
        ? { price: '30.00', compareAtPrice: '40.00', title: 'Blue' }
        : { price: '60.00', title: 'Red' },
    );
    const blueDear = productWithVariants(['Blue', 'Red'], { title: 'Dear Blue Tee' }, (index) =>
      index === 0 ? { price: '60.00', title: 'Blue' } : { price: '30.00', title: 'Red' },
    );
    const deals = collection({
      handle: 'deals',
      title: 'Deals',
      productExternalIds: [blueCheap.externalId, blueDear.externalId],
    });
    const data = storeInput({ products: [blueCheap, blueDear], collections: [deals] });
    const conditions: CollectionExpectation['conditions'] = [
      { field: 'VARIANT_TITLE', relation: 'EQUALS', value: 'blue' },
      { field: 'VARIANT_PRICE', relation: 'LESS_THAN', value: '50' },
    ];
    const all = runContent(rule, data, {
      expectations: [{ collection: 'deals', check: 'ONLY', match: 'ALL', conditions }],
    });
    expect(
      listItems(all.findings[0]?.evidence ?? [], 'In the collection but not expected'),
    ).toEqual(['Dear Blue Tee']);
    const any = runContent(rule, data, {
      expectations: [{ collection: 'deals', check: 'ONLY', match: 'ANY', conditions }],
    });
    expect(any.findings).toEqual([]);
    const discounted = runContent(rule, data, {
      expectations: [
        {
          collection: 'deals',
          check: 'ONLY',
          match: 'ALL',
          conditions: [{ field: 'VARIANT_COMPARE_AT_PRICE', relation: 'IS_SET', value: '' }],
        },
      ],
    });
    expect(listItems(discounted.findings[0]?.evidence ?? [], 'Expectations')).toEqual([
      'Only matching products: Compare-at price is set',
    ]);
    expect(discounted.findings[0]?.detail).toBe('1 member not expected');
  });

  it('reports an expectation for a collection that doesn’t exist, with the closest handle', () => {
    const { data } = shirtsStore();
    const host = data.storeHosts[0] ?? '';
    const { findings, execution } = runContent(rule, data, {
      expectations: [
        byType('EXACT', `https://${host}/collections/shirtz?page=2`),
        byType('INCLUDE', '/collections/Shirts/'),
      ],
    });
    expect(findings.map((finding) => [finding.entityKey, finding.detail])).toEqual([
      [
        'collection-handle:shirtz',
        'No collection has the handle “shirtz” — did you mean “shirts”?',
      ],
      [findings[1]?.entityKey, '1 expected product missing'],
    ]);
    expect(execution?.applicable).toBe(2);
  });

  it('names products that share a title by their handle too', () => {
    const member = shirt('Linen Shirt', { handle: 'linen-shirt' });
    const twin = shirt('Linen Shirt', { handle: 'linen-shirt-1' });
    const shirts = collection({ handle: 'shirts', productExternalIds: [member.externalId] });
    const { findings } = runContent(
      rule,
      storeInput({ products: [member, twin], collections: [shirts] }),
      { expectations: [byType('INCLUDE')] },
    );
    expect(listItems(findings[0]?.evidence ?? [], 'Expected but not in the collection')).toEqual([
      'Linen Shirt (linen-shirt-1)',
    ]);
  });

  it('checks nothing until an expectation is set', () => {
    const { data } = shirtsStore();
    const { findings, execution } = runContent(rule, data);
    expect(findings).toEqual([]);
    expect(execution?.status).toBe('NOT_APPLICABLE');
  });

  it('reads handles typed, pasted as a path or as a URL', () => {
    const host = storeInput().storeHosts[0] ?? '';
    expect(handleKey(' Shirts ')).toBe('shirts');
    expect(handleKey('/collections/shirts/')).toBe('shirts');
    expect(handleKey(`https://${host}/collections/shirts?page=2#top`)).toBe('shirts');
    expect(handleKey(`https://${host}/collections/shirts/products/linen`)).toBe('shirts');
  });
});

describe('expectation settings', () => {
  const issues = (value: unknown) =>
    expectationConditionSchema
      .safeParse(value)
      .error?.issues.map((issue) => [issue.path.join('.'), issue.message]);

  it('rejects relations a field can’t use and missing or non-numeric values', () => {
    expect(issues({ field: 'PRODUCT_TYPE', relation: 'GREATER_THAN', value: '5' })).toEqual([
      ['relation', 'Product type can’t use “is greater than”'],
    ]);
    expect(issues({ field: 'VARIANT_PRICE', relation: 'LESS_THAN', value: 'cheap' })).toEqual([
      ['value', 'Enter a number'],
    ]);
    expect(issues({ field: 'PRODUCT_TAG', relation: 'EQUALS', value: '  ' })).toEqual([
      ['value', 'Enter a value'],
    ]);
    expect(issues({ field: 'VARIANT_COMPARE_AT_PRICE', relation: 'IS_SET' })).toBeUndefined();
  });

  it('needs a collection and at least one condition', () => {
    const parsed = collectionExpectationSchema.safeParse({ collection: '', conditions: [] });
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
      'collection',
      'conditions',
    ]);
  });

  it('tells the settings page how to edit each option', () => {
    const editors = Object.fromEntries(
      ruleCatalog().map((entry) => [entry.id, entry.optionEditors]),
    );
    expect(editors['content.collection.expectation_mismatch']).toEqual({
      expectations: 'collection-expectations',
    });
    // An empty list of entries is JSON, not one value per line.
    expect(editors['content.product.required_metafields']).toEqual({ requirements: 'json' });
    expect(editors['content.product.price_zero']).toEqual({ allowedTags: 'list' });
    expect(editors['content.product.description_short']).toEqual({ minWords: 'number' });
    expect(editors['content.product.sku_missing']).toEqual({ onlyTracked: 'boolean' });
    expect(editors['content.product.title_missing']).toBeNull();
  });
});
