import type { StoreInventoryLevel } from '@qa/core';
import { z } from 'zod';
import type { Finding, Rule } from '../../types.js';
import { defineRule } from '../../types.js';
import { summaryRule, variantRule } from '../factories.js';
import {
  levelsOf,
  levelsTable,
  liveProducts,
  locationLabel,
  locationsById,
  valueKey,
  variantRecord,
} from '../helpers.js';
import type { AuditProduct, AuditVariant, StoreAuditInput } from '../types.js';
import { variantLabel } from './product-rules.js';

const inventory = { module: 'CONTENT', category: 'INVENTORY' } as const;

const trackedVariants = (input: StoreAuditInput) =>
  liveProducts(input).flatMap((product) =>
    product.variants
      .filter((variant) => variant.inventoryTracked)
      .map((variant) => ({ product, variant })),
  );

/** Locations that can ship online orders. */
const fulfilsOnline = (input: StoreAuditInput, level: StoreInventoryLevel): boolean => {
  const location = locationsById(input).get(level.locationExternalId);
  return Boolean(location?.isActive && location.fulfillsOnlineOrders);
};

const available = (level: StoreInventoryLevel): number => level.quantities.available ?? 0;

/** One issue per inventory level (variant × location) that fails `check`. */
function levelRule(spec: {
  id: string;
  severity: 'HIGH' | 'MEDIUM';
  title: string;
  description: string;
  recommendation: string;
  check: (level: StoreInventoryLevel) => { title: string; detail: string; quantity: string } | null;
}): Rule<StoreAuditInput> {
  const { check, ...meta } = spec;
  return defineRule<StoreAuditInput>({
    ...inventory,
    ...meta,
    findingType: spec.severity === 'HIGH' ? 'DEFECT' : 'WARNING',
    scope: 'INVENTORY_LEVEL',
    evaluate(input) {
      const locations = locationsById(input);
      const checked: string[] = [];
      const findings: Finding[] = [];
      for (const { product, variant } of trackedVariants(input)) {
        for (const level of levelsOf(input, variant)) {
          checked.push(level.externalId);
          const result = check(level);
          if (!result) {
            continue;
          }
          const where = locationLabel(
            locations.get(level.locationExternalId),
            level.locationExternalId,
          );
          findings.push({
            entityKey: level.externalId,
            pageUrl: product.onlineStoreUrl,
            title: `${result.title} at ${where}`,
            detail: result.detail,
            evidence: [
              variantRecord(input, product, variant, [{ name: 'Location', value: where }]),
              levelsTable(input, [level]),
              { kind: 'text', label: 'Quantity used', value: result.quantity },
            ],
          });
        }
      }
      return { applicable: checked.length, findings, checked };
    },
  });
}

const madeToOrderSchema = z
  .array(z.string().trim().min(1).max(255))
  .max(50)
  .default(['made-to-order', 'made to order', 'preorder', 'pre-order', 'backorder']);

const isMadeToOrder = (product: AuditProduct, tags: readonly string[]): boolean => {
  const wanted = new Set(tags.map(valueKey));
  return product.tags.some((tag) => wanted.has(valueKey(tag)));
};

export const zeroAvailable = variantRule({
  ...inventory,
  id: 'content.inventory.zero_available',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Variant is out of stock',
  description:
    'No available units at any active location. Zero stock is not automatically an error: variants that allow overselling or are tagged made-to-order are reported for information only.',
  recommendation: 'Restock, allow overselling for made-to-order items, or hide the variant.',
  options: z.object({ madeToOrderTags: madeToOrderSchema }),
  appliesTo: ({ variant }, input) =>
    variant.inventoryTracked && levelsOf(input, variant).length > 0,
  check: ({ product, variant }, input, { madeToOrderTags }) => {
    const levels = levelsOf(input, variant).filter(
      (level) => locationsById(input).get(level.locationExternalId)?.isActive ?? false,
    );
    const total = levels.reduce((sum, level) => sum + available(level), 0);
    if (total > 0) {
      return null;
    }
    const evidence = [
      levelsTable(input, levels),
      {
        kind: 'text' as const,
        label: 'Quantity used',
        value: 'available (sum of active locations)',
      },
    ];
    if (variant.inventoryPolicy === 'CONTINUE') {
      return {
        severity: 'INFO',
        findingType: 'INFO',
        detail: 'Out of stock, overselling allowed',
        evidence,
      };
    }
    if (isMadeToOrder(product, madeToOrderTags)) {
      return { severity: 'INFO', findingType: 'INFO', detail: 'Tagged made-to-order', evidence };
    }
    return { detail: `${total} available`, evidence };
  },
});

export const negativeAvailable = levelRule({
  id: 'content.inventory.negative_available',
  severity: 'HIGH',
  title: 'Negative available stock',
  description:
    'Available stock below zero means more units were sold or committed than exist — usually a sync or adjustment error.',
  recommendation: 'Count the stock at this location and correct the quantity.',
  check: (level) =>
    available(level) < 0
      ? {
          title: 'Negative available stock',
          detail: `available ${available(level)} (on hand ${level.quantities.on_hand ?? '—'})`,
          quantity: 'available',
        }
      : null,
});

export const committedExceedsOnHand = levelRule({
  id: 'content.inventory.committed_exceeds_on_hand',
  severity: 'MEDIUM',
  title: 'Committed stock exceeds on-hand stock',
  description:
    'More units are committed to unfulfilled orders than are physically on hand at this location.',
  recommendation: 'Restock or reassign the open orders to a location that has the stock.',
  check: (level) => {
    const { committed, on_hand: onHand } = level.quantities;
    return committed !== undefined && onHand !== undefined && committed > onHand
      ? {
          title: 'Committed stock exceeds on hand',
          detail: `committed ${committed} > on hand ${onHand}`,
          quantity: 'committed vs on_hand',
        }
      : null;
  },
});

export const stockNotFulfillable = variantRule({
  ...inventory,
  id: 'content.inventory.stock_not_fulfillable',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Stock only at locations that can’t ship online orders',
  description:
    'All available units sit at locations that are inactive or don’t fulfil online orders, so online shoppers see the variant as unavailable.',
  recommendation: 'Move stock to a fulfilling location or enable online fulfilment there.',
  appliesTo: ({ variant }, input) =>
    variant.inventoryTracked &&
    variant.inventoryPolicy === 'DENY' &&
    levelsOf(input, variant).some((level) => available(level) > 0),
  check: ({ variant }, input) => {
    const levels = levelsOf(input, variant);
    const fulfillable = levels.some((level) => fulfilsOnline(input, level) && available(level) > 0);
    return fulfillable
      ? null
      : {
          detail: 'No available stock at a fulfilling location',
          evidence: [
            levelsTable(input, levels),
            { kind: 'text', label: 'Quantity used', value: 'available' },
          ],
        };
  },
});

export const missingInventoryRecord = variantRule({
  ...inventory,
  id: 'content.inventory.missing_record',
  severity: 'LOW',
  findingType: 'WARNING',
  title: 'Tracked variant has no inventory record',
  description:
    'The variant tracks inventory but no inventory item or location level was returned, so its stock can’t be checked.',
  recommendation: 'Open the variant’s inventory settings and assign it to a location.',
  appliesTo: ({ variant }) => variant.inventoryTracked,
  check: ({ variant }, input) =>
    levelsOf(input, variant).length === 0
      ? {
          detail: variant.inventoryItemId ? 'No location levels' : 'No inventory item',
          evidence: [],
        }
      : null,
});

const labelOf = (product: AuditProduct, variant: AuditVariant): string =>
  `${variantLabel(product, variant)}${variant.sku ? ` (${variant.sku})` : ''}`;

export const untracked = summaryRule({
  ...inventory,
  id: 'content.inventory.untracked',
  severity: 'INFO',
  findingType: 'INFO',
  title: 'Variants without inventory tracking',
  description:
    'These variants never run out of stock in the store. That is normal for digital, made-to-order or unlimited items — review the list for physical goods you meant to track.',
  recommendation:
    'Turn on inventory tracking for physical stock you want to protect from overselling.',
  listLabel: 'Variants',
  collect: (input) => {
    const all = liveProducts(input).flatMap((product) =>
      product.variants.map((variant) => ({ product, variant })),
    );
    return {
      considered: all.length,
      affected: all
        .filter(({ variant }) => !variant.inventoryTracked)
        .map(({ product, variant }) => labelOf(product, variant)),
    };
  },
  summarize: (affected, considered) =>
    `${affected} of ${considered} variants don’t track inventory`,
});

export const locationImbalance = summaryRule({
  ...inventory,
  id: 'content.inventory.location_imbalance',
  severity: 'INFO',
  findingType: 'INFO',
  title: 'Stock uneven across fulfilling locations',
  description:
    'These variants have stock at some fulfilling locations and none at others. Inventory at one location may not serve every market — review whether stock should be rebalanced.',
  recommendation: 'Check that each market’s fulfilling location holds the stock it needs.',
  listLabel: 'Variants',
  collect: (input) => {
    const candidates = trackedVariants(input).filter(
      ({ variant }) =>
        levelsOf(input, variant).filter((level) => fulfilsOnline(input, level)).length > 1,
    );
    return {
      considered: candidates.length,
      affected: candidates
        .filter(({ variant }) => {
          const levels = levelsOf(input, variant).filter((level) => fulfilsOnline(input, level));
          return (
            levels.some((level) => available(level) > 0) &&
            levels.some((level) => available(level) <= 0)
          );
        })
        .map(({ product, variant }) => labelOf(product, variant)),
    };
  },
  summarize: (affected) => `${affected} variants are stocked at only some fulfilling locations`,
});
