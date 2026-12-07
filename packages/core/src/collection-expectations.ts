import { z } from 'zod';
import { COLLECTION_CONDITION_FIELDS, type CollectionConditionField } from './store-models.js';

/**
 * Collection conditions in the store admin's words (P8-02), and the membership expectations a
 * merchant sets for collections (P8-06, PRD §6.6: “for manual collections, evaluate whether product
 * relationships match configured expectations or user-defined business rules”). Shared by the
 * engine, which checks them, and the web app, which edits them.
 */

export const CONDITION_FIELD_LABELS: Record<CollectionConditionField, string> = {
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

export const CONDITION_RELATION_LABELS: Readonly<Record<string, string>> = {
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

/** Relations for text fields (tags, title, type, vendor, status, variant title). */
export const TEXT_CONDITION_RELATIONS = [
  'EQUALS',
  'NOT_EQUALS',
  'CONTAINS',
  'DOES_NOT_CONTAIN',
  'STARTS_WITH',
  'ENDS_WITH',
] as const;

/** Relations for amounts and quantities (price, compare-at price, inventory). */
export const NUMBER_CONDITION_RELATIONS = [
  'EQUALS',
  'NOT_EQUALS',
  'GREATER_THAN',
  'LESS_THAN',
  'IS_SET',
  'IS_NOT_SET',
] as const;

export type ConditionRelation =
  | (typeof TEXT_CONDITION_RELATIONS)[number]
  | (typeof NUMBER_CONDITION_RELATIONS)[number];

const NUMBER_FIELDS: ReadonlySet<CollectionConditionField> = new Set([
  'VARIANT_PRICE',
  'VARIANT_COMPARE_AT_PRICE',
  'VARIANT_INVENTORY',
]);

export const isNumberField = (field: CollectionConditionField): boolean => NUMBER_FIELDS.has(field);

/** The relations a field can use. */
export const relationsFor = (field: CollectionConditionField): readonly ConditionRelation[] =>
  isNumberField(field) ? NUMBER_CONDITION_RELATIONS : TEXT_CONDITION_RELATIONS;

/** “is set” / “is not set” compare nothing. */
export const relationTakesValue = (relation: string): boolean => !relation.startsWith('IS_');

/** What an expectation checks: matching products that are missing, members that don't match, or both. */
export const COLLECTION_EXPECTATION_CHECKS = ['EXACT', 'INCLUDE', 'ONLY'] as const;
export type CollectionExpectationCheck = (typeof COLLECTION_EXPECTATION_CHECKS)[number];

export const COLLECTION_EXPECTATION_CHECK_LABELS: Record<CollectionExpectationCheck, string> = {
  EXACT: 'Exactly the matching products',
  INCLUDE: 'Every matching product',
  ONLY: 'Only matching products',
};

export const expectationConditionSchema = z
  .object({
    field: z.enum(COLLECTION_CONDITION_FIELDS),
    relation: z.enum([...new Set([...TEXT_CONDITION_RELATIONS, ...NUMBER_CONDITION_RELATIONS])]),
    value: z.string().trim().max(255).default(''),
  })
  .superRefine((condition, ctx) => {
    if (!relationsFor(condition.field).includes(condition.relation)) {
      ctx.addIssue({
        code: 'custom',
        path: ['relation'],
        message: `${CONDITION_FIELD_LABELS[condition.field]} can’t use “${CONDITION_RELATION_LABELS[condition.relation]}”`,
      });
      return;
    }
    if (!relationTakesValue(condition.relation)) {
      return;
    }
    if (condition.value === '') {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'Enter a value' });
    } else if (isNumberField(condition.field) && !Number.isFinite(Number(condition.value))) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'Enter a number' });
    }
  });
export type ExpectationCondition = z.infer<typeof expectationConditionSchema>;

export const collectionExpectationSchema = z.object({
  /** Handle of the collection, as in its URL (`/collections/<handle>`). */
  collection: z.string().trim().min(1).max(255),
  check: z.enum(COLLECTION_EXPECTATION_CHECKS).default('EXACT'),
  /** Whether a product must match all conditions or any one of them. */
  match: z.enum(['ALL', 'ANY']).default('ALL'),
  conditions: z.array(expectationConditionSchema).min(1).max(20),
});
export type CollectionExpectation = z.infer<typeof collectionExpectationSchema>;

export const collectionExpectationsSchema = z.array(collectionExpectationSchema).max(100);
