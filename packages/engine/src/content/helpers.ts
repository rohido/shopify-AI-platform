import type { EvidenceItem, StoreInventoryLevel, StoreMedia } from '@qa/core';
import type {
  AuditArticle,
  AuditCollection,
  AuditLocation,
  AuditProduct,
  AuditVariant,
  StoreAuditInput,
} from './types.js';

/** Products a customer can reach (unlisted products are live, just hidden from search/collections). */
export const isLive = (product: AuditProduct): boolean =>
  product.status === 'ACTIVE' || product.status === 'UNLISTED';

export const liveProducts = (input: StoreAuditInput): AuditProduct[] =>
  input.products.filter(isLive);

/** Goods, as opposed to gift cards: those need no SKU, no stock and no tax, and cost what they are worth. */
export const isGoods = (product: AuditProduct): boolean => !product.isGiftCard;

/** Same value regardless of case and spacing. */
export const valueKey = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();

/** Spelling key: ignores case, spacing and punctuation ("Acme Co." ≈ "ACME co"). */
export const spellingKey = (value: string): string =>
  value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export const isBlank = (value: string | null | undefined): boolean => (value ?? '').trim() === '';

/** Parses a decimal money string; null when it isn't a finite number. */
export function parseMoney(value: string | null): number | null {
  if (value === null || value.trim() === '' || !/^-?\d+(\.\d+)?$/.test(value.trim())) {
    return null;
  }
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

/** GTIN-8/12/13/14 check digit (GS1 mod-10). Null when the value isn't GTIN-shaped. */
export function gtinCheck(code: string): boolean | null {
  const digits = code.trim();
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) {
    return null;
  }
  const body = digits.slice(0, -1);
  let sum = 0;
  for (let i = 0; i < body.length; i += 1) {
    const digit = Number(body[body.length - 1 - i]);
    sum += i % 2 === 0 ? digit * 3 : digit;
  }
  return (10 - (sum % 10)) % 10 === Number(digits.at(-1));
}

export const isImage = (media: StoreMedia): boolean => media.mediaType === 'IMAGE';

export function isPublishedOn(
  publications: readonly { channelName: string | null; isPublished: boolean }[],
  channel: string,
): boolean {
  const wanted = valueKey(channel);
  return publications.some(
    (publication) => publication.isPublished && valueKey(publication.channelName ?? '') === wanted,
  );
}

const memo = <T>(build: (input: StoreAuditInput) => T) => {
  const cache = new WeakMap<StoreAuditInput, T>();
  return (input: StoreAuditInput): T => {
    let value = cache.get(input);
    if (value === undefined) {
      value = build(input);
      cache.set(input, value);
    }
    return value;
  };
};

/** Inventory levels by inventory item id. */
export const levelsByItem = memo((input) => {
  const map = new Map<string, StoreInventoryLevel[]>();
  for (const level of input.inventoryLevels) {
    const list = map.get(level.inventoryItemId);
    if (list) {
      list.push(level);
    } else {
      map.set(level.inventoryItemId, [level]);
    }
  }
  return map;
});

export const locationsById = memo(
  (input) => new Map(input.locations.map((location) => [location.externalId, location])),
);

export const productsByHandle = memo(
  (input) => new Map(input.products.map((product) => [product.handle, product])),
);

export const collectionsByHandle = memo(
  (input) => new Map(input.collections.map((collection) => [collection.handle, collection])),
);

export const levelsOf = (input: StoreAuditInput, variant: AuditVariant): StoreInventoryLevel[] =>
  variant.inventoryItemId ? (levelsByItem(input).get(variant.inventoryItemId) ?? []) : [];

/** Whether the place of a stock level is in use; one the store's data doesn't mention counts as such. */
export const isOpen = (input: StoreAuditInput, level: StoreInventoryLevel): boolean =>
  locationsById(input).get(level.locationExternalId)?.isActive ?? true;

/** Whether a variant can be bought now: stock somewhere, untracked, or overselling allowed. */
export function isPurchasable(input: StoreAuditInput, variant: AuditVariant): boolean {
  if (!variant.inventoryTracked || variant.inventoryPolicy === 'CONTINUE') {
    return true;
  }
  const levels = levelsOf(input, variant);
  if (levels.length === 0) {
    return (variant.inventoryQuantity ?? 0) > 0;
  }
  return levels.some((level) => (level.quantities.available ?? 0) > 0);
}

/**
 * How evidence names products: the title, plus the handle when another product has the same
 * title (“Demo Product 11 (demo-product-12)”), so lists stay unambiguous.
 */
export const productLabels = memo((input) => {
  const counts = new Map<string, number>();
  for (const product of input.products) {
    const key = valueKey(product.title);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map(
    input.products.map((product) => {
      const title = product.title.trim() || product.handle;
      const shared = (counts.get(valueKey(product.title)) ?? 0) > 1;
      return [product.externalId, shared ? `${title} (${product.handle})` : title];
    }),
  );
});

export const excerpt = (text: string, max = 160): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const field = (name: string, value: string | number | null | undefined) =>
  value === null || value === undefined || value === '' ? [] : [{ name, value: String(value) }];

export function productRecord(
  input: StoreAuditInput,
  product: AuditProduct,
  extra: { name: string; value: string }[] = [],
): EvidenceItem {
  return {
    kind: 'record',
    label: 'Product',
    source: input.source,
    externalId: product.externalId,
    adminUrl: product.adminUrl,
    fields: [
      ...field('Title', product.title),
      ...field('Handle', product.handle),
      ...field('Status', product.status),
      ...field('Variants', product.variants.length),
      ...extra,
    ],
  };
}

export function variantRecord(
  input: StoreAuditInput,
  product: AuditProduct,
  variant: AuditVariant,
  extra: { name: string; value: string }[] = [],
): EvidenceItem {
  return {
    kind: 'record',
    label: 'Variant',
    source: input.source,
    externalId: variant.externalId,
    adminUrl: variant.adminUrl ?? product.adminUrl,
    fields: [
      ...field('Product', product.title),
      ...field('Variant', product.hasOnlyDefaultVariant ? 'Default' : variant.title),
      ...field('SKU', variant.sku),
      ...field('Price', variant.price),
      ...extra,
    ],
  };
}

export function collectionRecord(
  input: StoreAuditInput,
  collection: AuditCollection,
  extra: { name: string; value: string }[] = [],
): EvidenceItem {
  return {
    kind: 'record',
    label: 'Collection',
    source: input.source,
    externalId: collection.externalId,
    adminUrl: collection.adminUrl,
    fields: [
      ...field('Title', collection.title),
      ...field('Handle', collection.handle),
      ...field('Type', collection.collectionType === 'SMART' ? 'Automated' : 'Manual'),
      ...field('Products', collection.productExternalIds.length),
      ...extra,
    ],
  };
}

export function articleRecord(
  input: StoreAuditInput,
  article: AuditArticle,
  extra: { name: string; value: string }[] = [],
): EvidenceItem {
  return {
    kind: 'record',
    label: 'Article',
    source: input.source,
    externalId: article.externalId,
    adminUrl: article.adminUrl,
    fields: [
      ...field('Title', article.title),
      ...field('Blog', article.blogTitle),
      ...field('Handle', article.handle),
      ...field('Status', article.isPublished ? 'Published' : 'Hidden'),
      ...extra,
    ],
  };
}

export function locationLabel(location: AuditLocation | undefined, id: string): string {
  if (!location) {
    return id;
  }
  const flags = [
    location.isActive ? null : 'inactive',
    location.fulfillsOnlineOrders ? null : 'no online fulfilment',
  ].filter(Boolean);
  return flags.length > 0 ? `${location.name} (${flags.join(', ')})` : location.name;
}

/** Location × quantity table — every quantity name kept apart (PRD §6.4). */
export function levelsTable(
  input: StoreAuditInput,
  levels: readonly StoreInventoryLevel[],
): EvidenceItem {
  const locations = locationsById(input);
  const quantity = (value: number | undefined) => (value === undefined ? '—' : String(value));
  return {
    kind: 'table',
    label: 'Inventory by location',
    columns: ['Location', 'Available', 'On hand', 'Committed', 'Incoming'],
    rows: levels.map((level) => [
      locationLabel(locations.get(level.locationExternalId), level.locationExternalId),
      quantity(level.quantities.available),
      quantity(level.quantities.on_hand),
      quantity(level.quantities.committed),
      quantity(level.quantities.incoming),
    ]),
  };
}
