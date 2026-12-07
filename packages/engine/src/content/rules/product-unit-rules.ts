import { evidenceList } from '@qa/core';
import { shortHash } from '../../rules/helpers.js';
import type { Finding } from '../../types.js';
import { defineRule } from '../../types.js';
import { productRule } from '../factories.js';
import { liveProducts, valueKey } from '../helpers.js';
import type { AuditProduct, StoreAuditInput } from '../types.js';
import {
  type Dimension,
  formatAmount,
  type Measurements,
  measurementsOf,
  type UnitSystem,
} from '../units.js';

/**
 * Measurement units in product copy (P8-05, PRD §6.3 E “inconsistent measurement units”):
 * conversions that don't add up, and products that use metric where similar ones use imperial.
 */

const product = { module: 'CONTENT', category: 'PRODUCT_DATA' } as const;

const DIMENSION_LABEL: Record<Dimension, string> = {
  LENGTH: 'lengths',
  WEIGHT: 'weights',
  VOLUME: 'volumes',
};
const SYSTEM_LABEL: Record<UnitSystem, string> = { METRIC: 'metric', IMPERIAL: 'imperial' };

const measured = new WeakMap<AuditProduct, Measurements>();
/** Title, description and option values (sizes such as “500 ml” live there). */
function measurementsFor(item: AuditProduct): Measurements {
  let result = measured.get(item);
  if (!result) {
    result = measurementsOf([
      item.title,
      item.description.text,
      ...new Set(item.variants.flatMap((variant) => variant.options.map((option) => option.value))),
    ]);
    measured.set(item, result);
  }
  return result;
}

export const unitConversionWrong = productRule({
  ...product,
  id: 'content.product.unit_conversion_wrong',
  severity: 'MEDIUM',
  findingType: 'WARNING',
  title: 'Unit conversion looks wrong',
  description:
    'The product gives a measurement in both metric and imperial units, but the two values don’t match — shoppers using one of them get the wrong size, weight or volume.',
  recommendation:
    'Recalculate the converted value (1 in = 2.54 cm, 1 lb = 453.6 g, 1 fl oz = 29.57 ml) or give one system only.',
  appliesTo: (item) => measurementsFor(item).pairs.length > 0,
  check: (item) => {
    const wrong = measurementsFor(item).pairs.filter((pair) => !pair.consistent);
    const [first] = wrong;
    if (!first) {
      return null;
    }
    return {
      detail: `${first.metric.text} is given as ${first.imperial.text} (≈ ${formatAmount(first.expected)} ${first.imperial.unit})`,
      evidence: [
        {
          kind: 'table',
          label: 'Measurements given in both systems',
          columns: ['Metric', 'Stated', 'Converts to'],
          rows: wrong.map((pair) => [
            pair.metric.text,
            pair.imperial.text,
            `${formatAmount(pair.expected)} ${pair.imperial.unit}`,
          ]),
        },
      ],
    };
  },
});

/** Dimensions a product gives in one system here and in the other there, without pairing them. */
function mixedDimensions(item: AuditProduct): [Dimension, string[], string[]][] {
  return [...measurementsFor(item).unpaired].flatMap(
    ([dimension, quantities]): [Dimension, string[], string[]][] => {
      const metric = quantities.filter((quantity) => quantity.system === 'METRIC');
      const imperial = quantities.filter((quantity) => quantity.system === 'IMPERIAL');
      return metric.length > 0 && imperial.length > 0
        ? [
            [
              dimension,
              metric.map((quantity) => quantity.text),
              imperial.map((quantity) => quantity.text),
            ],
          ]
        : [];
    },
  );
}

export const unitsMixed = productRule({
  ...product,
  id: 'content.product.units_mixed',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  // Some trades mix by convention (screens and wheels in inches, frames in cm): opt-in.
  defaultEnabled: false,
  title: 'Product copy mixes metric and imperial units',
  description:
    'Some measurements are given only in metric units and others only in imperial units, so shoppers have to convert between them. Off by default: some categories mix systems by convention (screen and wheel sizes in inches).',
  recommendation:
    'Use one system throughout, or give both for every measurement, e.g. “30 cm (11.8 in)”.',
  appliesTo: (item) => measurementsFor(item).quantities.length > 0,
  check: (item) => {
    const mixed = mixedDimensions(item);
    const [first] = mixed;
    if (!first) {
      return null;
    }
    return {
      detail: `${DIMENSION_LABEL[first[0]]} in ${first[1].slice(0, 2).join(', ')} and ${first[2].slice(0, 2).join(', ')}`,
      evidence: [
        {
          kind: 'table',
          label: 'Measurements in one system only',
          columns: ['Measures', 'Metric', 'Imperial'],
          rows: mixed.map(([dimension, metric, imperial]) => [
            DIMENSION_LABEL[dimension],
            metric.join(', '),
            imperial.join(', '),
          ]),
        },
      ],
    };
  },
});

/** A type needs a few products with units before “most use metric” means anything. */
const MIN_PRODUCTS_PER_TYPE = 3;

type BySystem = Map<UnitSystem, AuditProduct[]>;

export const unitsInconsistentAcrossType = defineRule<StoreAuditInput>({
  ...product,
  id: 'content.product.units_inconsistent',
  severity: 'LOW',
  findingType: 'RECOMMENDATION',
  scope: 'GROUP',
  title: 'Products of one type use different unit systems',
  description:
    'Within one product type, some products give measurements only in metric units and others only in imperial units, which makes them hard to compare.',
  recommendation:
    'Pick one system for the type (or give both everywhere) and update the products that differ.',
  evaluate(input) {
    // type → dimension → system → products giving that dimension in that system only
    const byType = new Map<string, { label: string; dimensions: Map<Dimension, BySystem> }>();
    for (const item of liveProducts(input)) {
      const typeKey = valueKey(item.productType ?? '');
      if (!typeKey) {
        continue;
      }
      for (const [dimension, quantities] of measurementsFor(item).unpaired) {
        const systems = new Set(quantities.map((quantity) => quantity.system));
        const [system] = systems;
        if (systems.size !== 1 || !system) {
          continue; // Mixed within the product: the units_mixed rule's.
        }
        const entry = byType.get(typeKey) ?? {
          label: item.productType ?? '',
          dimensions: new Map<Dimension, BySystem>(),
        };
        const bySystem = entry.dimensions.get(dimension) ?? new Map<UnitSystem, AuditProduct[]>();
        bySystem.set(system, [...(bySystem.get(system) ?? []), item]);
        entry.dimensions.set(dimension, bySystem);
        byType.set(typeKey, entry);
      }
    }
    const checked: string[] = [];
    const findings: Finding[] = [];
    for (const [typeKey, { label, dimensions }] of byType) {
      for (const [dimension, bySystem] of dimensions) {
        const metric = bySystem.get('METRIC') ?? [];
        const imperial = bySystem.get('IMPERIAL') ?? [];
        if (metric.length + imperial.length < MIN_PRODUCTS_PER_TYPE) {
          continue;
        }
        const entityKey = `units:${shortHash(typeKey)}:${dimension.toLowerCase()}`;
        checked.push(entityKey);
        if (metric.length === 0 || imperial.length === 0) {
          continue;
        }
        const [minority, system]: [AuditProduct[], UnitSystem] =
          metric.length <= imperial.length ? [metric, 'METRIC'] : [imperial, 'IMPERIAL'];
        findings.push({
          entityKey,
          detail: `${label}: ${minority.length} of ${metric.length + imperial.length} products give ${DIMENSION_LABEL[dimension]} in ${SYSTEM_LABEL[system]} units only`,
          evidence: [
            evidenceList(
              `Products using ${SYSTEM_LABEL[system]} ${DIMENSION_LABEL[dimension]}`,
              minority.map((item) => item.title),
            ),
          ],
        });
      }
    }
    return { applicable: checked.length, checked, findings };
  },
});
