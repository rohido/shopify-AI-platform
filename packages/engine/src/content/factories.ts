import { type EvidenceItem, evidenceList, MAX_EVIDENCE_ITEMS } from '@qa/core';
import type { z } from 'zod';
import { groupBy, shortHash } from '../rules/helpers.js';
import type { Finding, Rule, RuleMeta } from '../types.js';
import { defineRule } from '../types.js';
import {
  articleRecord,
  collectionRecord,
  liveProducts,
  productRecord,
  spellingKey,
  valueKey,
  variantRecord,
} from './helpers.js';
import type {
  AuditArticle,
  AuditCollection,
  AuditProduct,
  AuditVariant,
  StoreAuditInput,
} from './types.js';

type CheckResult = Omit<Finding, 'entityKey' | 'pageUrl'> | null;

export type ContentMeta<Options> = Omit<RuleMeta, 'scope' | 'module'> & {
  options?: z.ZodType<Options>;
};

const CONTENT = { module: 'CONTENT' } as const;

/**
 * Builds a rule that judges entities one by one: one issue per failing entity keyed by its
 * external id, and every evaluated entity reported as checked so fixes verify per entity.
 */
function entityRule<Entity, Options>(
  spec: ContentMeta<Options> & {
    scope: RuleMeta['scope'];
    entities: (input: StoreAuditInput, options: Options) => Entity[];
    key: (entity: Entity) => string;
    /** Names the record in the issue title ("Product has no images — Linen Shirt"). */
    label: (entity: Entity) => string;
    pageUrl: (entity: Entity) => string | null;
    record: (input: StoreAuditInput, entity: Entity) => EvidenceItem;
    check: (entity: Entity, input: StoreAuditInput, options: Options) => CheckResult;
  },
): Rule<StoreAuditInput> {
  const { entities, key, label, pageUrl, record, check, ...meta } = spec;
  return defineRule<StoreAuditInput, Options>({
    ...CONTENT,
    ...meta,
    evaluate(input, options) {
      const candidates = entities(input, options);
      const findings: Finding[] = [];
      for (const entity of candidates) {
        const result = check(entity, input, options);
        if (result) {
          findings.push({
            entityKey: key(entity),
            pageUrl: pageUrl(entity),
            title: `${meta.title} — ${label(entity)}`,
            ...result,
            evidence: [record(input, entity), ...result.evidence],
          });
        }
      }
      return { applicable: candidates.length, findings, checked: candidates.map(key) };
    },
  });
}

/** One issue per live product that fails `check`. */
export function productRule<Options = undefined>(
  spec: ContentMeta<Options> & {
    appliesTo?: (product: AuditProduct, input: StoreAuditInput, options: Options) => boolean;
    check: (product: AuditProduct, input: StoreAuditInput, options: Options) => CheckResult;
  },
): Rule<StoreAuditInput> {
  const { appliesTo, ...rest } = spec;
  return entityRule<AuditProduct, Options>({
    ...rest,
    scope: 'PRODUCT',
    entities: (input, options) =>
      liveProducts(input).filter((product) => appliesTo?.(product, input, options) ?? true),
    key: (product) => product.externalId,
    label: (product) => product.title || product.handle,
    pageUrl: (product) => product.onlineStoreUrl,
    record: (input, product) => productRecord(input, product),
  });
}

interface VariantOf {
  product: AuditProduct;
  variant: AuditVariant;
}

/** One issue per variant (of a live product) that fails `check`. */
export function variantRule<Options = undefined>(
  spec: ContentMeta<Options> & {
    appliesTo?: (item: VariantOf, input: StoreAuditInput, options: Options) => boolean;
    check: (item: VariantOf, input: StoreAuditInput, options: Options) => CheckResult;
  },
): Rule<StoreAuditInput> {
  const { appliesTo, ...rest } = spec;
  return entityRule<VariantOf, Options>({
    ...rest,
    scope: 'VARIANT',
    entities: (input, options) =>
      liveProducts(input)
        .flatMap((product) => product.variants.map((variant) => ({ product, variant })))
        .filter((item) => appliesTo?.(item, input, options) ?? true),
    key: (item) => item.variant.externalId,
    label: (item) =>
      item.product.hasOnlyDefaultVariant
        ? item.product.title || item.product.handle
        : `${item.product.title} / ${item.variant.title}`,
    pageUrl: (item) => item.product.onlineStoreUrl,
    record: (input, item) => variantRecord(input, item.product, item.variant),
  });
}

/** One issue per collection that fails `check`. */
export function collectionRule<Options = undefined>(
  spec: ContentMeta<Options> & {
    appliesTo?: (collection: AuditCollection, input: StoreAuditInput) => boolean;
    check: (collection: AuditCollection, input: StoreAuditInput, options: Options) => CheckResult;
  },
): Rule<StoreAuditInput> {
  const { appliesTo, ...rest } = spec;
  return entityRule<AuditCollection, Options>({
    ...rest,
    scope: 'COLLECTION',
    entities: (input) =>
      input.collections.filter((collection) => appliesTo?.(collection, input) ?? true),
    key: (collection) => collection.externalId,
    label: (collection) => collection.title,
    pageUrl: () => null,
    record: (input, collection) => collectionRecord(input, collection),
  });
}

/** One issue per published article that fails `check`. */
export function articleRule<Options = undefined>(
  spec: ContentMeta<Options> & {
    check: (article: AuditArticle, input: StoreAuditInput, options: Options) => CheckResult;
  },
): Rule<StoreAuditInput> {
  return entityRule<AuditArticle, Options>({
    ...spec,
    scope: 'ARTICLE',
    entities: (input) => input.articles.filter((article) => article.isPublished),
    key: (article) => article.externalId,
    label: (article) => article.title,
    pageUrl: () => null,
    record: (input, article) => articleRecord(input, article),
  });
}

/**
 * Flags records sharing a value (duplicate titles, SKUs…). One issue per shared value; a value
 * still in use but no longer shared counts as a verified fix for its group.
 */
export function duplicateRule<Item>(
  spec: ContentMeta<undefined> & {
    /** Group-key prefix and wording, e.g. "sku" / "SKU". */
    keyPrefix: string;
    label: string;
    noun: string;
    items: (input: StoreAuditInput) => Item[];
    value: (item: Item) => string | null;
    normalize?: (value: string) => string;
    columns: string[];
    row: (item: Item) => string[];
  },
): Rule<StoreAuditInput> {
  const {
    keyPrefix,
    label,
    noun,
    items,
    value,
    normalize = valueKey,
    columns,
    row,
    ...meta
  } = spec;
  const entityKey = (key: string) => `${keyPrefix}:${shortHash(key)}`;
  return defineRule<StoreAuditInput>({
    ...CONTENT,
    ...meta,
    scope: 'GROUP',
    evaluate(input) {
      const candidates = items(input).filter((item) => (value(item) ?? '').trim() !== '');
      const groups = groupBy(candidates, (item) => normalize(value(item) ?? ''));
      const duplicates = [...groups].filter(([, group]) => group.length > 1);
      return {
        applicable: candidates.length,
        failed: duplicates.reduce((sum, [, group]) => sum + group.length, 0),
        checked: [...groups.keys()].map(entityKey),
        findings: duplicates.map(([key, group]) => {
          const shown = (group[0] && value(group[0])) ?? key;
          return {
            entityKey: entityKey(key),
            title: `${group.length} ${noun} share the ${label} “${shown.slice(0, 80)}”`,
            detail: `${group.length} ${noun}`,
            evidence: [
              {
                kind: 'table',
                label: `${noun[0]?.toUpperCase()}${noun.slice(1)} with this ${label}`,
                columns,
                rows: group.slice(0, MAX_EVIDENCE_ITEMS).map(row),
                ...(group.length > MAX_EVIDENCE_ITEMS ? { total: group.length } : {}),
              },
            ],
          };
        }),
      };
    },
  });
}

/**
 * Flags one value written several ways ("Acme", "ACME ", "acme."), which splits filters, reports
 * and automated collections. One issue per value family.
 */
export function spellingRule(
  spec: ContentMeta<undefined> & {
    keyPrefix: string;
    label: string;
    values: (input: StoreAuditInput) => string[];
  },
): Rule<StoreAuditInput> {
  const { keyPrefix, label, values, ...meta } = spec;
  const entityKey = (key: string) => `${keyPrefix}:${shortHash(key)}`;
  return defineRule<StoreAuditInput>({
    ...CONTENT,
    ...meta,
    scope: 'GROUP',
    evaluate(input) {
      const used = values(input)
        .map((value) => value.trim())
        .filter((value) => value !== '' && spellingKey(value) !== '');
      const families = groupBy(used, spellingKey);
      const findings: Finding[] = [];
      for (const [key, family] of families) {
        const spellings = groupBy(family, (value) => value);
        if (spellings.size < 2) {
          continue;
        }
        const ranked = [...spellings].sort((a, b) => b[1].length - a[1].length);
        findings.push({
          entityKey: entityKey(key),
          title: `${label} “${ranked[0]?.[0]}” is written ${spellings.size} ways`,
          detail: ranked.map(([spelling]) => `“${spelling}”`).join(', '),
          evidence: [
            {
              kind: 'table',
              label: 'Spellings in use',
              columns: ['Spelling', 'Products'],
              rows: ranked.map(([spelling, uses]) => [spelling, String(uses.length)]),
            },
          ],
        });
      }
      return {
        applicable: families.size,
        failed: findings.length,
        checked: [...families.keys()].map(entityKey),
        findings,
      };
    },
  });
}

/**
 * One store-wide finding listing every affected record — for observations that would be noise as
 * one issue per record (untracked inventory, products outside collections, non-taxable items).
 */
export function summaryRule<Options = undefined>(
  spec: ContentMeta<Options> & {
    /** Records considered and the ones to report (labels shown in the evidence list). */
    collect: (
      input: StoreAuditInput,
      options: Options,
    ) => { considered: number; affected: string[] };
    summarize: (affected: number, considered: number) => string;
    listLabel: string;
  },
): Rule<StoreAuditInput> {
  const { collect, summarize, listLabel, ...meta } = spec;
  return defineRule<StoreAuditInput, Options>({
    ...CONTENT,
    ...meta,
    scope: 'SITE',
    evaluate(input, options) {
      const { considered, affected } = collect(input, options);
      return {
        applicable: considered,
        failed: affected.length,
        checked: ['store'],
        findings:
          affected.length === 0
            ? []
            : [
                {
                  entityKey: 'store',
                  title: summarize(affected.length, considered),
                  detail: `${affected.length} of ${considered}`,
                  evidence: [evidenceList(listLabel, affected)],
                },
              ],
      };
    },
  });
}
