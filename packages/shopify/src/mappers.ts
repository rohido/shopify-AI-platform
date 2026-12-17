import {
  type ChannelPublication,
  type CollectionCondition,
  type CollectionConditionField,
  type CollectionSource,
  INVENTORY_POLICIES,
  type MenuItemKind,
  PRODUCT_STATUSES,
  type ShopInfo,
  type StoreArticle,
  type StoreBlog,
  type StoreCollection,
  type StoreInventoryLevel,
  type StoreLocation,
  type StoreMedia,
  type StoreMenu,
  type StoreMenuItem,
  type StoreMetafield,
  type StorePage,
  type StoreProduct,
  type StoreVariant,
} from '@qa/core';
import { z } from 'zod';
import type { BulkGroup } from './bulk.js';

/**
 * Shopify payload → platform-independent models (P3-06). Every line is validated with zod (an
 * external API boundary); a line that doesn't match is skipped and counted, never half-imported.
 */

/** Shopify GIDs look like `gid://shopify/Product/123`. */
export function gidType(id: unknown): string | null {
  return typeof id === 'string'
    ? (/^gid:\/\/shopify\/([A-Za-z0-9]+)\//.exec(id)?.[1] ?? null)
    : null;
}

const nullableString = z
  .string()
  .nullable()
  .optional()
  .transform((value) => value ?? null);
const seoSchema = z
  .object({ title: nullableString, description: nullableString })
  .nullable()
  .optional()
  .transform((value) => value ?? { title: null, description: null });

const publicationLineSchema = z.object({
  isPublished: z.boolean(),
  publishDate: nullableString,
  publication: z
    .object({ id: z.string(), catalog: z.object({ title: nullableString }).nullable().optional() })
    .nullable()
    .optional(),
});

const metafieldLineSchema = z.object({
  namespace: z.string(),
  key: z.string(),
  type: z.string(),
  value: z.string(),
});

const productLineSchema = z.object({
  id: z.string(),
  title: z.string(),
  handle: z.string(),
  descriptionHtml: z.string().nullable().optional(),
  vendor: nullableString,
  productType: nullableString,
  status: z.enum(PRODUCT_STATUSES),
  isGiftCard: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
  publishedAt: nullableString,
  onlineStoreUrl: nullableString,
  totalInventory: z.number().nullable().optional(),
  tracksInventory: z.boolean().default(false),
  hasOnlyDefaultVariant: z.boolean().default(false),
  templateSuffix: nullableString,
  category: z.object({ fullName: z.string() }).nullable().optional(),
  seo: seoSchema,
  featuredMedia: z.object({ id: z.string() }).nullable().optional(),
});

const variantLineSchema = z.object({
  id: z.string(),
  title: z.string(),
  sku: nullableString,
  barcode: nullableString,
  price: z.union([z.string(), z.number()]).transform(String),
  compareAtPrice: z
    .union([z.string(), z.number()])
    .nullable()
    .optional()
    .transform((value) => (value === null || value === undefined ? null : String(value))),
  taxable: z.boolean(),
  inventoryPolicy: z.enum(INVENTORY_POLICIES),
  inventoryQuantity: z.number().nullable().optional(),
  position: z.number(),
  selectedOptions: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
  inventoryItem: z
    .object({ id: z.string(), tracked: z.boolean(), requiresShipping: z.boolean() })
    .nullable()
    .optional(),
});

const mediaLineSchema = z.object({
  id: z.string(),
  mediaContentType: z.string(),
  alt: nullableString,
  status: nullableString,
  image: z
    .object({
      url: z.string(),
      width: z.number().nullable().optional(),
      height: z.number().nullable().optional(),
    })
    .nullable()
    .optional(),
});

export interface MappedProduct {
  product: StoreProduct;
  variants: StoreVariant[];
  media: StoreMedia[];
}

export interface MapResult<T> {
  value: T | null;
  /** Lines (parent or children) that failed validation and were left out. */
  skipped: number;
}

/**
 * The sales channel a publication belongs to. Catalogs of app channels are titled “Channel Catalog
 * 191107629210 for Online Store” (API 2026-10); the channel is the part after “for”.
 */
export function channelNameOf(catalogTitle: string | null | undefined): string | null {
  const title = catalogTitle?.trim() ?? '';
  if (title === '') {
    return null;
  }
  return /^Channel Catalog \d+ for (.+)$/i.exec(title)?.[1]?.trim() ?? title;
}

function toPublication(line: unknown): ChannelPublication | null {
  const parsed = publicationLineSchema.safeParse(line);
  if (!parsed.success || !parsed.data.publication) {
    return null;
  }
  return {
    channelId: parsed.data.publication.id,
    channelName: channelNameOf(parsed.data.publication.catalog?.title),
    isPublished: parsed.data.isPublished,
    publishDate: parsed.data.publishDate,
  };
}

const isPublicationLine = (line: Record<string, unknown>): boolean =>
  'isPublished' in line && 'publication' in line;

export function mapProductGroup(group: BulkGroup): MapResult<MappedProduct> {
  const parent = productLineSchema.safeParse(group.parent);
  if (!parent.success || gidType(parent.data.id) !== 'Product') {
    return { value: null, skipped: 1 + group.children.length };
  }
  const p = parent.data;
  let skipped = 0;
  const variants: StoreVariant[] = [];
  const media: StoreMedia[] = [];
  const metafields: StoreMetafield[] = [];
  const publications: ChannelPublication[] = [];
  for (const child of group.children) {
    const type = gidType(child.id);
    if (type === 'ProductVariant') {
      const v = variantLineSchema.safeParse(child);
      if (!v.success) {
        skipped += 1;
        continue;
      }
      variants.push({
        externalId: v.data.id,
        productExternalId: p.id,
        title: v.data.title,
        sku: v.data.sku,
        barcode: v.data.barcode,
        price: v.data.price,
        compareAtPrice: v.data.compareAtPrice,
        taxable: v.data.taxable,
        inventoryPolicy: v.data.inventoryPolicy,
        inventoryQuantity: v.data.inventoryQuantity ?? null,
        position: v.data.position,
        options: v.data.selectedOptions,
        inventoryItemId: v.data.inventoryItem?.id ?? null,
        inventoryTracked: v.data.inventoryItem?.tracked ?? false,
        requiresShipping: v.data.inventoryItem?.requiresShipping ?? true,
      });
    } else if (type === 'Metafield') {
      const m = metafieldLineSchema.safeParse(child);
      if (m.success) {
        metafields.push(m.data);
      } else {
        skipped += 1;
      }
    } else if (type !== null) {
      const m = mediaLineSchema.safeParse(child);
      if (!m.success) {
        skipped += 1;
        continue;
      }
      media.push({
        externalId: m.data.id,
        productExternalId: p.id,
        mediaType: m.data.mediaContentType,
        alt: m.data.alt,
        status: m.data.status,
        url: m.data.image?.url ?? null,
        width: m.data.image?.width ?? null,
        height: m.data.image?.height ?? null,
        position: media.length + 1,
      });
    } else if (isPublicationLine(child)) {
      const publication = toPublication(child);
      if (publication) {
        publications.push(publication);
      } else {
        skipped += 1;
      }
    } else {
      skipped += 1;
    }
  }
  return {
    skipped,
    value: {
      product: {
        externalId: p.id,
        title: p.title,
        handle: p.handle,
        descriptionHtml: p.descriptionHtml ?? '',
        vendor: p.vendor,
        productType: p.productType,
        category: p.category?.fullName ?? null,
        status: p.status,
        isGiftCard: p.isGiftCard,
        tags: p.tags,
        publishedAt: p.publishedAt,
        onlineStoreUrl: p.onlineStoreUrl,
        seoTitle: p.seo.title,
        seoDescription: p.seo.description,
        totalInventory: p.totalInventory ?? null,
        tracksInventory: p.tracksInventory,
        hasOnlyDefaultVariant: p.hasOnlyDefaultVariant,
        templateSuffix: p.templateSuffix,
        featuredMediaId: p.featuredMedia?.id ?? null,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        publications,
        metafields,
      },
      variants,
      media,
    },
  };
}

const inventoryItemLineSchema = z.object({
  id: z.string(),
  sku: nullableString,
  tracked: z.boolean(),
});
const inventoryLevelLineSchema = z.object({
  id: z.string(),
  location: z.object({ id: z.string() }),
  quantities: z.array(z.object({ name: z.string(), quantity: z.number() })).default([]),
});
const QUANTITY_NAMES = new Set(['available', 'on_hand', 'committed', 'incoming']);

export function mapInventoryGroup(group: BulkGroup): MapResult<StoreInventoryLevel[]> {
  const item = inventoryItemLineSchema.safeParse(group.parent);
  if (!item.success || gidType(item.data.id) !== 'InventoryItem') {
    return { value: null, skipped: 1 + group.children.length };
  }
  let skipped = 0;
  const levels: StoreInventoryLevel[] = [];
  for (const child of group.children) {
    const level = inventoryLevelLineSchema.safeParse(child);
    if (!level.success) {
      skipped += 1;
      continue;
    }
    levels.push({
      externalId: level.data.id,
      inventoryItemId: item.data.id,
      locationExternalId: level.data.location.id,
      sku: item.data.sku,
      tracked: item.data.tracked,
      quantities: Object.fromEntries(
        level.data.quantities
          .filter((q) => QUANTITY_NAMES.has(q.name))
          .map((q) => [q.name, q.quantity]),
      ),
    });
  }
  return { value: levels, skipped };
}

const collectionLineSchema = z.object({
  id: z.string(),
  title: z.string(),
  handle: z.string(),
  descriptionHtml: z.string().nullable().optional(),
  updatedAt: z.string(),
  sortOrder: nullableString,
  templateSuffix: nullableString,
  seo: seoSchema,
  image: z
    .object({
      url: z.string(),
      altText: nullableString,
      width: z.number().int().nullable().optional(),
      height: z.number().int().nullable().optional(),
    })
    .nullable()
    .optional(),
  ruleSet: z
    .object({
      appliedDisjunctively: z.boolean(),
      rules: z.array(z.object({ column: z.string(), relation: z.string(), condition: z.string() })),
    })
    .nullable()
    .optional(),
});

export function mapCollectionGroup(group: BulkGroup): MapResult<StoreCollection> {
  const parent = collectionLineSchema.safeParse(group.parent);
  if (!parent.success || gidType(parent.data.id) !== 'Collection') {
    return { value: null, skipped: 1 + group.children.length };
  }
  let skipped = 0;
  const productExternalIds: string[] = [];
  const publications: ChannelPublication[] = [];
  for (const child of group.children) {
    if (gidType(child.id) === 'Product') {
      productExternalIds.push(child.id as string);
    } else if (isPublicationLine(child)) {
      const publication = toPublication(child);
      if (publication) {
        publications.push(publication);
      } else {
        skipped += 1;
      }
    } else {
      skipped += 1;
    }
  }
  const c = parent.data;
  return {
    skipped,
    value: {
      externalId: c.id,
      title: c.title,
      handle: c.handle,
      descriptionHtml: c.descriptionHtml ?? '',
      sortOrder: c.sortOrder,
      templateSuffix: c.templateSuffix,
      seoTitle: c.seo.title,
      seoDescription: c.seo.description,
      updatedAt: c.updatedAt,
      imageUrl: c.image?.url ?? null,
      imageAlt: c.image?.altText ?? null,
      imageWidth: c.image?.width ?? null,
      imageHeight: c.image?.height ?? null,
      collectionType: c.ruleSet ? 'SMART' : 'MANUAL',
      rules: c.ruleSet ?? null,
      productExternalIds,
      publications,
      // Read separately (COLLECTION_SOURCES_QUERY): selections are connections inside a list.
      sources: null,
    },
  };
}

const blogLineSchema = z.object({ id: z.string(), title: z.string(), handle: z.string() });
const articleLineSchema = z.object({
  id: z.string(),
  title: z.string(),
  handle: z.string(),
  body: z.string().nullable().optional(),
  summary: nullableString,
  author: z.object({ name: nullableString }).nullable().optional(),
  isPublished: z.boolean(),
  publishedAt: nullableString,
  updatedAt: z.string(),
  tags: z.array(z.string()).default([]),
  image: z
    .object({
      url: z.string(),
      altText: nullableString,
      width: z.number().int().nullable().optional(),
      height: z.number().int().nullable().optional(),
    })
    .nullable()
    .optional(),
  /** Aliased `global.title_tag` / `global.description_tag` metafields (search listing). */
  seoTitle: z.object({ value: nullableString }).nullable().optional(),
  seoDescription: z.object({ value: nullableString }).nullable().optional(),
});

export function mapBlogGroup(
  group: BulkGroup,
): MapResult<{ blog: StoreBlog; articles: StoreArticle[] }> {
  const parent = blogLineSchema.safeParse(group.parent);
  if (!parent.success || gidType(parent.data.id) !== 'Blog') {
    return { value: null, skipped: 1 + group.children.length };
  }
  let skipped = 0;
  const articles: StoreArticle[] = [];
  for (const child of group.children) {
    const a = articleLineSchema.safeParse(child);
    if (!a.success) {
      skipped += 1;
      continue;
    }
    articles.push({
      externalId: a.data.id,
      blogExternalId: parent.data.id,
      title: a.data.title,
      handle: a.data.handle,
      bodyHtml: a.data.body ?? '',
      summary: a.data.summary,
      author: a.data.author?.name ?? null,
      isPublished: a.data.isPublished,
      publishedAt: a.data.publishedAt,
      updatedAt: a.data.updatedAt,
      tags: a.data.tags,
      imageUrl: a.data.image?.url ?? null,
      imageAlt: a.data.image?.altText ?? null,
      imageWidth: a.data.image?.width ?? null,
      imageHeight: a.data.image?.height ?? null,
      seoTitle: a.data.seoTitle?.value ?? null,
      seoDescription: a.data.seoDescription?.value ?? null,
    });
  }
  const blog: StoreBlog = {
    externalId: parent.data.id,
    title: parent.data.title,
    handle: parent.data.handle,
  };
  return { skipped, value: { blog, articles } };
}

const pageLineSchema = z.object({
  id: z.string(),
  title: z.string(),
  handle: z.string(),
  body: z.string().nullable().optional(),
  bodySummary: nullableString,
  isPublished: z.boolean(),
  publishedAt: nullableString,
  updatedAt: z.string(),
  templateSuffix: nullableString,
});

export function mapPageGroup(group: BulkGroup): MapResult<StorePage> {
  const parsed = pageLineSchema.safeParse(group.parent);
  if (!parsed.success || gidType(parsed.data.id) !== 'Page') {
    return { value: null, skipped: 1 + group.children.length };
  }
  const p = parsed.data;
  return {
    skipped: group.children.length,
    value: {
      externalId: p.id,
      title: p.title,
      handle: p.handle,
      bodyHtml: p.body ?? '',
      bodySummary: p.bodySummary,
      isPublished: p.isPublished,
      publishedAt: p.publishedAt,
      updatedAt: p.updatedAt,
      templateSuffix: p.templateSuffix,
    },
  };
}

// ---------- collection sources (P8-02, 2026-07 collection model) ----------

const INCLUSION_PREFIX = 'CollectionSourceInclusionCondition';
const EXCLUSION_PREFIX = 'CollectionSourceExclusionCondition';
const COLLECTION_EXCLUSION = `${EXCLUSION_PREFIX}Collection`;

/** Condition types the evaluator models, by the platform's type name (minus the prefix). */
const CONDITION_FIELDS: Readonly<Record<string, CollectionConditionField>> = {
  ProductTag: 'PRODUCT_TAG',
  ProductTitle: 'PRODUCT_TITLE',
  ProductType: 'PRODUCT_TYPE',
  ProductVendor: 'PRODUCT_VENDOR',
  ProductStatus: 'PRODUCT_STATUS',
  VariantTitle: 'VARIANT_TITLE',
  VariantPrice: 'VARIANT_PRICE',
  VariantCompareAtPrice: 'VARIANT_COMPARE_AT_PRICE',
  VariantInventory: 'VARIANT_INVENTORY',
};

const amountSchema = z
  .object({ amount: z.union([z.string(), z.number()]) })
  .nullable()
  .optional();

/** Fields are aliased per type in the query (relation enums differ between condition types). */
const sourceConditionSchema = z
  .object({
    __typename: z.string(),
    tagRelation: z.string().optional(),
    titleRelation: z.string().optional(),
    typeRelation: z.string().optional(),
    vendorRelation: z.string().optional(),
    statusRelation: z.string().optional(),
    variantTitleRelation: z.string().optional(),
    priceRelation: z.string().optional(),
    compareAtRelation: z.string().optional(),
    inventoryRelation: z.string().optional(),
    values: z.array(z.string()).optional(),
    statusValues: z.array(z.string()).optional(),
    matchType: z.string().nullable().optional(),
    price: amountSchema,
    compareAt: amountSchema,
    quantity: z.number().nullable().optional(),
    collections: z.array(z.object({ id: z.string() })).optional(),
  })
  .loose();
type RawSourceCondition = z.infer<typeof sourceConditionSchema>;

const selectionsSchema = z
  .object({
    pageInfo: z.object({ hasNextPage: z.boolean() }),
    nodes: z.array(z.object({ product: z.object({ id: z.string() }) }).loose()),
  })
  .optional();

const sourceSchema = z
  .object({
    __typename: z.string(),
    id: z.string(),
    targetType: z.string().optional(),
    inclusion: z
      .object({
        matchType: z.string().nullable().optional(),
        conditions: z.array(sourceConditionSchema),
        selections: selectionsSchema,
      })
      .nullable()
      .optional(),
    exclusion: z
      .object({
        matchType: z.string().nullable().optional(),
        conditions: z.array(sourceConditionSchema),
        selections: selectionsSchema,
      })
      .nullable()
      .optional(),
    collections: z.array(z.object({ id: z.string() })).optional(),
  })
  .loose();

const collectionSourcesSchema = z.object({ id: z.string(), sources: z.array(sourceSchema) });

export const collectionSourcesPageSchema = z.object({
  collections: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    nodes: z.array(z.unknown()),
  }),
});

function toCondition(raw: RawSourceCondition, prefix: string): CollectionCondition {
  const platformType = raw.__typename.startsWith(prefix)
    ? raw.__typename.slice(prefix.length)
    : raw.__typename;
  const relation =
    raw.tagRelation ??
    raw.titleRelation ??
    raw.typeRelation ??
    raw.vendorRelation ??
    raw.statusRelation ??
    raw.variantTitleRelation ??
    raw.priceRelation ??
    raw.compareAtRelation ??
    raw.inventoryRelation ??
    null;
  const amount = raw.price ?? raw.compareAt;
  const values =
    raw.values ??
    raw.statusValues ??
    (amount
      ? [String(amount.amount)]
      : typeof raw.quantity === 'number'
        ? [String(raw.quantity)]
        : []);
  return {
    // Unknown types arrive with their `__typename` only: kept, but never evaluated.
    field: relation ? (CONDITION_FIELDS[platformType] ?? null) : null,
    platformType,
    relation,
    values,
    matchType: raw.matchType === 'ALL' ? 'ALL' : 'ANY',
  };
}

function toSource(raw: z.infer<typeof sourceSchema>): CollectionSource {
  if (raw.__typename === 'CollectionConditionsSource') {
    const { inclusion, exclusion } = raw;
    const excluded = exclusion?.conditions ?? [];
    return {
      kind: 'CONDITIONS',
      externalId: raw.id,
      targetsVariants: raw.targetType === 'VARIANTS',
      matchType: inclusion?.matchType === 'ANY' ? 'ANY' : 'ALL',
      conditions: (inclusion?.conditions ?? []).map((item) => toCondition(item, INCLUSION_PREFIX)),
      includedProductIds: inclusion?.selections?.nodes.map((node) => node.product.id) ?? [],
      exclusion: {
        // Collection exclusions always apply on their own (ANY); the match type covers the rest.
        matchType: exclusion?.matchType === 'ALL' ? 'ALL' : 'ANY',
        conditions: excluded
          .filter((item) => item.__typename !== COLLECTION_EXCLUSION)
          .map((item) => toCondition(item, EXCLUSION_PREFIX)),
        collectionIds: excluded.flatMap((item) =>
          item.__typename === COLLECTION_EXCLUSION
            ? (item.collections ?? []).map((collection) => collection.id)
            : [],
        ),
        productIds: exclusion?.selections?.nodes.map((node) => node.product.id) ?? [],
      },
      selectionsComplete:
        !inclusion?.selections?.pageInfo.hasNextPage &&
        !exclusion?.selections?.pageInfo.hasNextPage,
    };
  }
  if (raw.__typename === 'CollectionSubCollectionsSource') {
    return {
      kind: 'SUB_COLLECTIONS',
      externalId: raw.id,
      collectionIds: (raw.collections ?? []).map((collection) => collection.id),
    };
  }
  return { kind: 'UNKNOWN', externalId: raw.id, platformType: raw.__typename };
}

export function mapCollectionSources(
  node: unknown,
): { collectionExternalId: string; sources: CollectionSource[] } | null {
  const parsed = collectionSourcesSchema.safeParse(node);
  return parsed.success
    ? { collectionExternalId: parsed.data.id, sources: parsed.data.sources.map(toSource) }
    : null;
}

interface RawMenuItem {
  id: string;
  title: string;
  type: string;
  url?: string | null | undefined;
  resourceId?: string | null | undefined;
  items?: RawMenuItem[] | undefined;
}

const menuItemSchema: z.ZodType<RawMenuItem> = z.object({
  id: z.string(),
  title: z.string(),
  type: z.string(),
  url: z.string().nullable().optional(),
  resourceId: z.string().nullable().optional(),
  get items() {
    return z.array(menuItemSchema).optional();
  },
});

const menuSchema = z.object({
  id: z.string(),
  handle: z.string(),
  title: z.string(),
  isDefault: z.boolean(),
  items: z.array(menuItemSchema),
});

export const menusPageSchema = z.object({
  menus: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    nodes: z.array(z.unknown()),
  }),
});

/** Shopify menu item types that open a synced record; the rest are built-in pages or URLs. */
const MENU_ITEM_KINDS: Readonly<Record<string, MenuItemKind>> = {
  PRODUCT: 'PRODUCT',
  COLLECTION: 'COLLECTION',
  PAGE: 'PAGE',
  BLOG: 'BLOG',
  ARTICLE: 'ARTICLE',
  HTTP: 'URL',
};

function toMenuItem(item: RawMenuItem): StoreMenuItem {
  return {
    externalId: item.id,
    title: item.title,
    kind: MENU_ITEM_KINDS[item.type] ?? 'BUILT_IN',
    url: item.url ?? null,
    resourceExternalId: item.resourceId ?? null,
    items: (item.items ?? []).map(toMenuItem),
  };
}

export function mapMenu(node: unknown): StoreMenu | null {
  const parsed = menuSchema.safeParse(node);
  if (!parsed.success) {
    return null;
  }
  return {
    externalId: parsed.data.id,
    handle: parsed.data.handle,
    title: parsed.data.title,
    isDefault: parsed.data.isDefault,
    items: parsed.data.items.map(toMenuItem),
  };
}

const locationSchema = z.object({
  id: z.string(),
  name: z.string(),
  isActive: z.boolean(),
  fulfillsOnlineOrders: z.boolean(),
  address: z.object({ countryCode: nullableString, city: nullableString }).nullable().optional(),
});

export const locationsPageSchema = z.object({
  locations: z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    nodes: z.array(z.unknown()),
  }),
});

export function mapLocation(node: unknown): StoreLocation | null {
  const parsed = locationSchema.safeParse(node);
  if (!parsed.success) {
    return null;
  }
  return {
    externalId: parsed.data.id,
    name: parsed.data.name,
    isActive: parsed.data.isActive,
    fulfillsOnlineOrders: parsed.data.fulfillsOnlineOrders,
    countryCode: parsed.data.address?.countryCode ?? null,
    city: parsed.data.address?.city ?? null,
  };
}

export const shopInfoResponseSchema = z.object({
  shop: z.object({
    id: z.string(),
    name: z.string(),
    myshopifyDomain: z.string(),
    primaryDomain: z.object({ host: z.string(), url: z.string() }),
    currencyCode: z.string(),
    ianaTimezone: z.string(),
    plan: z
      .object({
        publicDisplayName: nullableString,
        partnerDevelopment: z.boolean().default(false),
        shopifyPlus: z.boolean().default(false),
      })
      .nullable()
      .optional(),
  }),
  currentAppInstallation: z
    .object({ accessScopes: z.array(z.object({ handle: z.string() })) })
    .nullable()
    .optional(),
});

export function mapShopInfo(data: z.infer<typeof shopInfoResponseSchema>): {
  shop: ShopInfo;
  scopes: string[];
} {
  const { shop } = data;
  return {
    shop: {
      externalId: shop.id,
      name: shop.name,
      platformDomain: shop.myshopifyDomain,
      primaryDomain: shop.primaryDomain.host,
      primaryUrl: shop.primaryDomain.url,
      currencyCode: shop.currencyCode,
      timezone: shop.ianaTimezone,
      planName: shop.plan?.publicDisplayName ?? null,
      isDevelopment: shop.plan?.partnerDevelopment ?? false,
      isPlus: shop.plan?.shopifyPlus ?? false,
    },
    scopes: data.currentAppInstallation?.accessScopes.map((scope) => scope.handle) ?? [],
  };
}
