import type {
  CollectionCondition,
  CollectionConditionField,
  CollectionConditionsSource,
} from '@qa/core';
import type { AuditCollection, AuditProduct, AuditVariant, StoreAuditInput } from './types.js';

/**
 * Automated collections, evaluated from their sources (P8-02, the platform's 2026-07 model): a
 * product joins a conditions source when one of its variants satisfies the conditions (product
 * attributes are shared by every variant) or when it was selected by hand; exclusions then remove
 * products; sub-collection sources add the members of other collections. Text comparisons ignore
 * case and repeated spaces, as the platform does.
 */

const TEXT_FIELDS: ReadonlySet<CollectionConditionField> = new Set([
  'PRODUCT_TAG',
  'PRODUCT_TITLE',
  'PRODUCT_TYPE',
  'PRODUCT_VENDOR',
  'PRODUCT_STATUS',
  'VARIANT_TITLE',
]);
const TEXT_RELATIONS = new Set([
  'TAGGED_WITH',
  'NOT_TAGGED_WITH',
  'EQUALS',
  'NOT_EQUALS',
  'CONTAINS',
  'DOES_NOT_CONTAIN',
  'STARTS_WITH',
  'ENDS_WITH',
]);
const NUMBER_RELATIONS = new Set([
  'EQUALS',
  'NOT_EQUALS',
  'GREATER_THAN',
  'LESS_THAN',
  'IS_SET',
  'IS_NOT_SET',
]);
/** Half a cent: prices are compared as money, not as floating-point numbers. */
const CENT = 0.005;

export const FIELD_LABEL: Record<CollectionConditionField, string> = {
  PRODUCT_TAG: 'Product tag',
  PRODUCT_TITLE: 'Product title',
  PRODUCT_TYPE: 'Product type',
  PRODUCT_VENDOR: 'Product vendor',
  PRODUCT_STATUS: 'Product status',
  VARIANT_TITLE: 'Variant title',
  VARIANT_PRICE: 'Price',
  VARIANT_COMPARE_AT_PRICE: 'Compare-at price',
  VARIANT_INVENTORY: 'Inventory stock',
};

const RELATION_LABEL: Readonly<Record<string, string>> = {
  TAGGED_WITH: 'is',
  NOT_TAGGED_WITH: 'is not',
  EQUALS: 'is equal to',
  NOT_EQUALS: 'is not equal to',
  CONTAINS: 'contains',
  DOES_NOT_CONTAIN: 'does not contain',
  STARTS_WITH: 'starts with',
  ENDS_WITH: 'ends with',
  GREATER_THAN: 'is greater than',
  LESS_THAN: 'is less than',
  IS_SET: 'is set',
  IS_NOT_SET: 'is not set',
};

export const textKey = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();

/** "Product tag is “sale”" — the way the store admin words a condition. */
export function conditionText(condition: CollectionCondition, value?: string): string {
  if (!condition.field || !condition.relation) {
    return `${condition.platformType} condition`;
  }
  const relation = RELATION_LABEL[condition.relation] ?? condition.relation.toLowerCase();
  const values = value === undefined ? condition.values : [value];
  const shown = values
    .map((entry) => `“${entry}”`)
    .join(condition.matchType === 'ALL' ? ' and ' : ' or ');
  return `${FIELD_LABEL[condition.field]} ${relation}${shown ? ` ${shown}` : ''}`;
}

/** The condition can be worked out from the synced catalogue. */
export function isEvaluable(condition: CollectionCondition): boolean {
  if (!condition.field || !condition.relation) {
    return false;
  }
  if (TEXT_FIELDS.has(condition.field)) {
    return TEXT_RELATIONS.has(condition.relation) && condition.values.length > 0;
  }
  return (
    NUMBER_RELATIONS.has(condition.relation) &&
    (condition.relation.startsWith('IS_') ||
      (condition.values.length > 0 &&
        condition.values.every((value) => Number.isFinite(Number(value)))))
  );
}

function textValues(
  field: CollectionConditionField,
  product: AuditProduct,
  variant: AuditVariant | null,
): string[] {
  switch (field) {
    case 'PRODUCT_TAG':
      return product.tags;
    case 'PRODUCT_TITLE':
      return [product.title];
    case 'PRODUCT_TYPE':
      return [product.productType ?? ''];
    case 'PRODUCT_VENDOR':
      return [product.vendor ?? ''];
    case 'PRODUCT_STATUS':
      return [product.status];
    default:
      return variant ? [variant.title] : [];
  }
}

function numberValue(field: CollectionConditionField, variant: AuditVariant): number | null {
  switch (field) {
    case 'VARIANT_PRICE':
      return Number(variant.price);
    case 'VARIANT_COMPARE_AT_PRICE':
      return variant.compareAtPrice === null ? null : Number(variant.compareAtPrice);
    default:
      return variant.inventoryQuantity ?? 0;
  }
}

function matchesText(relation: string, actual: readonly string[], wanted: string): boolean {
  const want = textKey(wanted);
  const have = actual.map(textKey);
  switch (relation) {
    case 'TAGGED_WITH':
    case 'EQUALS':
      return have.includes(want);
    case 'NOT_TAGGED_WITH':
    case 'NOT_EQUALS':
      return !have.includes(want);
    case 'CONTAINS':
      return have.some((value) => value.includes(want));
    case 'DOES_NOT_CONTAIN':
      return !have.some((value) => value.includes(want));
    case 'STARTS_WITH':
      return have.some((value) => value.startsWith(want));
    default:
      return have.some((value) => value.endsWith(want));
  }
}

function matchesNumber(relation: string, actual: number | null, wanted: string): boolean {
  if (relation === 'IS_SET' || relation === 'IS_NOT_SET') {
    return (actual !== null) === (relation === 'IS_SET');
  }
  if (actual === null || !Number.isFinite(actual)) {
    return false;
  }
  const want = Number(wanted);
  switch (relation) {
    case 'EQUALS':
      return Math.abs(actual - want) < CENT;
    case 'NOT_EQUALS':
      return Math.abs(actual - want) >= CENT;
    case 'GREATER_THAN':
      return actual > want;
    default:
      return actual < want;
  }
}

/** Whether a product (looked at through one variant) satisfies an evaluable condition. */
export function satisfies(
  condition: CollectionCondition,
  product: AuditProduct,
  variant: AuditVariant | null,
): boolean {
  const { field, relation } = condition;
  if (!field || !relation) {
    return false;
  }
  if (TEXT_FIELDS.has(field)) {
    const actual = textValues(field, product, variant);
    const results = condition.values.map((value) => matchesText(relation, actual, value));
    return condition.matchType === 'ALL' ? results.every(Boolean) : results.some(Boolean);
  }
  if (!variant) {
    return false;
  }
  const actual = numberValue(field, variant);
  const values = relation.startsWith('IS_') ? [''] : condition.values;
  const results = values.map((value) => matchesNumber(relation, actual, value));
  return condition.matchType === 'ALL' ? results.every(Boolean) : results.some(Boolean);
}

const variantsOf = (product: AuditProduct): (AuditVariant | null)[] =>
  product.variants.length > 0 ? product.variants : [null];

/** Some variant satisfies the source's conditions (all or any, as the source says). */
function matchesConditions(source: CollectionConditionsSource, product: AuditProduct): boolean {
  if (source.conditions.length === 0) {
    return false;
  }
  return variantsOf(product).some((variant) =>
    source.matchType === 'ALL'
      ? source.conditions.every((condition) => satisfies(condition, product, variant))
      : source.conditions.some((condition) => satisfies(condition, product, variant)),
  );
}

function isExcluded(
  source: CollectionConditionsSource,
  product: AuditProduct,
  members: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const { exclusion } = source;
  if (
    exclusion.productIds.includes(product.externalId) ||
    exclusion.collectionIds.some((id) => members.get(id)?.has(product.externalId))
  ) {
    return true;
  }
  if (exclusion.conditions.length === 0) {
    return false;
  }
  // Exclusion conditions test product attributes only (tag, type, vendor, category).
  return exclusion.matchType === 'ALL'
    ? exclusion.conditions.every((condition) => satisfies(condition, product, null))
    : exclusion.conditions.some((condition) => satisfies(condition, product, null));
}

/** Why a collection's expected membership can't be worked out here; null when it can. */
export function notEvaluableBecause(
  collection: AuditCollection,
  members: ReadonlyMap<string, ReadonlySet<string>>,
): string | null {
  const sources = collection.sources ?? [];
  for (const source of sources) {
    if (source.kind === 'UNKNOWN') {
      return `uses a ${source.platformType} source`;
    }
    const referenced =
      source.kind === 'SUB_COLLECTIONS' ? source.collectionIds : source.exclusion.collectionIds;
    if (referenced.some((id) => !members.has(id))) {
      return 'refers to a collection that wasn’t synced';
    }
    if (source.kind === 'CONDITIONS') {
      const unknown = [...source.conditions, ...source.exclusion.conditions].find(
        (condition) => !isEvaluable(condition),
      );
      if (unknown) {
        return `has a ${unknown.field ? conditionText(unknown) : `${unknown.platformType}`} condition`;
      }
      if (!source.selectionsComplete) {
        return 'has more manual selections than were read';
      }
    }
  }
  return null;
}

/** Automated collections: they define membership with conditions or other collections. */
export const isAutomated = (collection: AuditCollection): boolean =>
  (collection.sources ?? []).some(
    (source) =>
      source.kind === 'SUB_COLLECTIONS' ||
      (source.kind === 'CONDITIONS' && source.conditions.length > 0),
  );

/** Every collection's actual members, for sub-collection sources and collection exclusions. */
export function membersByCollection(input: StoreAuditInput): Map<string, ReadonlySet<string>> {
  return new Map(
    input.collections.map((collection) => [
      collection.externalId,
      new Set(collection.productExternalIds),
    ]),
  );
}

const evaluated = new WeakMap<
  StoreAuditInput,
  { members: Map<string, ReadonlySet<string>>; expected: Map<string, Set<string> | null> }
>();

/** `expectedMembers`, worked out once per audit input (rules and facts share it). */
export function expectedFor(
  input: StoreAuditInput,
  collection: AuditCollection,
): Set<string> | null {
  let entry = evaluated.get(input);
  if (!entry) {
    entry = { members: membersByCollection(input), expected: new Map() };
    evaluated.set(input, entry);
  }
  if (!entry.expected.has(collection.externalId)) {
    entry.expected.set(collection.externalId, expectedMembers(collection, input, entry.members));
  }
  return entry.expected.get(collection.externalId) ?? null;
}

/** Product ids the collection's sources select; null when they can't be worked out here. */
export function expectedMembers(
  collection: AuditCollection,
  input: StoreAuditInput,
  members: ReadonlyMap<string, ReadonlySet<string>> = membersByCollection(input),
): Set<string> | null {
  if (!collection.sources || notEvaluableBecause(collection, members) !== null) {
    return null;
  }
  const expected = new Set<string>();
  for (const source of collection.sources) {
    if (source.kind === 'SUB_COLLECTIONS') {
      for (const id of source.collectionIds) {
        for (const productId of members.get(id) ?? []) {
          expected.add(productId);
        }
      }
      continue;
    }
    if (source.kind !== 'CONDITIONS') {
      return null;
    }
    const selected = new Set(source.includedProductIds);
    for (const product of input.products) {
      const included = selected.has(product.externalId) || matchesConditions(source, product);
      if (included && !isExcluded(source, product, members)) {
        expected.add(product.externalId);
      }
    }
  }
  return expected;
}

const POSITIVE_TEXT_RELATIONS = new Set([
  'TAGGED_WITH',
  'EQUALS',
  'CONTAINS',
  'STARTS_WITH',
  'ENDS_WITH',
]);

/** Values of a field across the catalogue, for "did you mean" suggestions (with their counts). */
function catalogueValues(
  field: CollectionConditionField,
  input: StoreAuditInput,
): Map<string, { value: string; products: number }> {
  const values = new Map<string, { value: string; products: number }>();
  for (const product of input.products) {
    const seen = new Set<string>();
    for (const variant of variantsOf(product)) {
      for (const value of textValues(field, product, variant)) {
        const key = textKey(value);
        if (key !== '' && !seen.has(key)) {
          seen.add(key);
          const entry = values.get(key) ?? { value: value.trim(), products: 0 };
          entry.products += 1;
          values.set(key, entry);
        }
      }
    }
  }
  return values;
}

/** Levenshtein distance, stopping once it exceeds `limit`. */
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) {
    return limit + 1;
  }
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
      current.push(value);
      best = Math.min(best, value);
    }
    if (best > limit) {
      return limit + 1;
    }
    previous = current;
  }
  return previous[b.length] ?? limit + 1;
}

const compact = (value: string): string => value.replace(/[^\p{L}\p{N}]+/gu, '');

/** The closest existing value: same letters and digits, or one or two typos away. */
function closest(
  wanted: string,
  values: ReadonlyMap<string, { value: string; products: number }>,
): { value: string; products: number } | null {
  const key = textKey(wanted);
  const limit = key.length >= 8 ? 2 : key.length >= 4 ? 1 : 0;
  let best: { value: string; products: number; score: number } | null = null;
  for (const [candidate, entry] of values) {
    const score =
      compact(candidate) === compact(key) && compact(key) !== ''
        ? 0
        : distance(candidate, key, limit);
    if (
      score <= limit &&
      (best === null ||
        score < best.score ||
        (score === best.score && entry.products > best.products))
    ) {
      best = { ...entry, score };
    }
  }
  return best ? { value: best.value, products: best.products } : null;
}

export interface DeadCondition {
  condition: CollectionCondition;
  value: string;
  suggestion: { value: string; products: number } | null;
}

/**
 * Text values in a collection's inclusion conditions that no product in the catalogue has — the
 * usual sign of a typo (“sumer” for “summer”), with the closest existing value when there is one.
 */
export function deadConditions(
  collection: AuditCollection,
  input: StoreAuditInput,
): DeadCondition[] {
  const dead: DeadCondition[] = [];
  const cache = new Map<
    CollectionConditionField,
    Map<string, { value: string; products: number }>
  >();
  for (const source of collection.sources ?? []) {
    if (source.kind !== 'CONDITIONS') {
      continue;
    }
    for (const condition of source.conditions) {
      const { field, relation } = condition;
      if (
        !field ||
        !relation ||
        !TEXT_FIELDS.has(field) ||
        field === 'PRODUCT_STATUS' ||
        !POSITIVE_TEXT_RELATIONS.has(relation)
      ) {
        continue;
      }
      for (const value of condition.values) {
        const single: CollectionCondition = { ...condition, values: [value], matchType: 'ANY' };
        const matched = input.products.some((product) =>
          variantsOf(product).some((variant) => satisfies(single, product, variant)),
        );
        if (matched) {
          continue;
        }
        const values = cache.get(field) ?? catalogueValues(field, input);
        cache.set(field, values);
        const exact = relation === 'TAGGED_WITH' || relation === 'EQUALS';
        dead.push({ condition, value, suggestion: exact ? closest(value, values) : null });
      }
    }
  }
  return dead;
}
