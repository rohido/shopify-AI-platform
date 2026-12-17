import { Injectable } from '@nestjs/common';
import type {
  ChannelPublication,
  CollectionSource,
  PageSnapshotMetadata,
  StoreInventoryLevel,
  StoreMedia,
  StoreMetafield,
} from '@qa/core';
import { extractFragment } from '@qa/crawler';
import {
  type AuditArticle,
  type AuditCollection,
  type AuditProduct,
  type ContentJobType,
  type HtmlFacts,
  type ShownOffer,
  type StoreAuditInput,
  shownOffers,
} from '@qa/engine';
import { adminUrl, storefrontId } from '@qa/shopify';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

/** Parts of the snapshot a sub-module reads (everything else is left empty to save work). */
interface Needs {
  descriptions: boolean;
  media: boolean;
  inventory: boolean;
  collections: boolean;
  articles: boolean;
}

const NEEDS: Record<ContentJobType, Needs> = {
  'product-audit': {
    descriptions: true,
    media: true,
    inventory: false,
    collections: false,
    articles: false,
  },
  'inventory-audit': {
    descriptions: false,
    media: false,
    inventory: true,
    collections: false,
    articles: false,
  },
  'collection-audit': {
    descriptions: false,
    media: false,
    inventory: true,
    collections: true,
    articles: false,
  },
  'blog-audit': {
    descriptions: false,
    media: false,
    inventory: false,
    collections: true,
    articles: true,
  },
  'media-audit': {
    descriptions: false,
    media: true,
    inventory: false,
    collections: true,
    articles: true,
  },
  'ai-content': {
    descriptions: true,
    media: false,
    inventory: false,
    collections: false,
    articles: true,
  },
};

const NO_TEXT: HtmlFacts = { text: '', wordCount: 0, headings: [], images: [], links: [] };
const SOURCE = 'Shopify Admin API';

const variantSelect = {
  externalId: true,
  title: true,
  sku: true,
  barcode: true,
  price: true,
  compareAtPrice: true,
  taxable: true,
  inventoryPolicy: true,
  inventoryQuantity: true,
  position: true,
  options: true,
  inventoryItemId: true,
  inventoryTracked: true,
  requiresShipping: true,
} as const satisfies Prisma.ProductVariantSelect;

/** Decimal → money string keeping at least two decimals ("24" → "24.00", "1.250" stays). */
const money = (value: Prisma.Decimal): string => value.toFixed(Math.max(2, value.decimalPlaces()));

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

const asArray = <T>(value: Prisma.JsonValue): T[] => (Array.isArray(value) ? (value as T[]) : []);

const hostOf = (value: string | null | undefined): string | null => {
  if (!value) {
    return null;
  }
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * Turns a project's synced store tables into the pure engine's `StoreAuditInput` (PRD §6),
 * parsing rich text once and adding admin deep links. Returns null when no store is connected.
 */
@Injectable()
export class StoreInputLoader {
  constructor(private readonly prisma: PrismaService) {}

  async load(
    projectId: string,
    jobType: ContentJobType,
    now: Date,
  ): Promise<StoreAuditInput | null> {
    const integration = await this.prisma.projectIntegration.findUnique({
      where: { projectId },
      select: { shopDomain: true, shopInfo: true, project: { select: { websiteUrl: true } } },
    });
    if (!integration) {
      return null;
    }
    const needs = NEEDS[jobType];
    const shop = integration.shopDomain;
    const link = (externalId: string, productExternalId?: string) =>
      adminUrl(shop, externalId, productExternalId);
    const primaryDomain = (integration.shopInfo as { primaryDomain?: unknown } | null)
      ?.primaryDomain;

    const [products, descriptions, media, levels, locations, collections, articles, blogs, sync] =
      await Promise.all([
        this.prisma.product.findMany({
          where: { projectId },
          orderBy: { handle: 'asc' },
          select: {
            id: true,
            externalId: true,
            title: true,
            handle: true,
            vendor: true,
            productType: true,
            category: true,
            status: true,
            isGiftCard: true,
            tags: true,
            publishedAt: true,
            onlineStoreUrl: true,
            seoTitle: true,
            seoDescription: true,
            totalInventory: true,
            tracksInventory: true,
            hasOnlyDefaultVariant: true,
            templateSuffix: true,
            featuredMediaId: true,
            publications: true,
            metafields: true,
            sourceCreatedAt: true,
            sourceUpdatedAt: true,
            variants: { select: variantSelect, orderBy: { position: 'asc' } },
          },
        }),
        needs.descriptions
          ? this.prisma.product.findMany({
              where: { projectId },
              select: { externalId: true, descriptionHtml: true },
            })
          : [],
        needs.media
          ? this.prisma.productMedia.findMany({
              where: { projectId },
              orderBy: { position: 'asc' },
              select: {
                productId: true,
                externalId: true,
                mediaType: true,
                altText: true,
                status: true,
                sourceUrl: true,
                width: true,
                height: true,
                position: true,
              },
            })
          : [],
        needs.inventory ? this.prisma.inventoryLevel.findMany({ where: { projectId } }) : [],
        this.prisma.location.findMany({ where: { projectId }, orderBy: { name: 'asc' } }),
        needs.collections
          ? this.prisma.collection.findMany({
              where: { projectId },
              orderBy: { handle: 'asc' },
              include: {
                products: { select: { productExternalId: true }, orderBy: { position: 'asc' } },
              },
            })
          : [],
        needs.articles
          ? this.prisma.article.findMany({
              where: { projectId },
              orderBy: { handle: 'asc' },
              include: { blog: { select: { externalId: true, title: true, handle: true } } },
            })
          : [],
        needs.articles
          ? this.prisma.blog.findMany({ where: { projectId }, orderBy: { handle: 'asc' } })
          : [],
        this.prisma.syncRun.findFirst({
          where: { projectId, status: 'COMPLETED' },
          orderBy: { completedAt: 'desc' },
          select: { completedAt: true },
        }),
      ]);

    const descriptionOf = new Map(
      descriptions.map((row) => [row.externalId, extractFragment(row.descriptionHtml)]),
    );
    const mediaByProduct = new Map<string, StoreMedia[]>();
    const externalIdOf = new Map(products.map((product) => [product.id, product.externalId]));
    for (const row of media) {
      const productExternalId = externalIdOf.get(row.productId) ?? '';
      const list = mediaByProduct.get(row.productId) ?? [];
      list.push({
        externalId: row.externalId,
        productExternalId,
        mediaType: row.mediaType,
        alt: row.altText,
        status: row.status,
        url: row.sourceUrl,
        width: row.width,
        height: row.height,
        position: row.position,
      });
      mediaByProduct.set(row.productId, list);
    }
    const collectionsOf = new Map<string, string[]>();
    for (const collection of collections) {
      for (const member of collection.products) {
        const list = collectionsOf.get(member.productExternalId) ?? [];
        list.push(collection.externalId);
        collectionsOf.set(member.productExternalId, list);
      }
    }

    const auditProducts = products.map(
      (product): AuditProduct => ({
        externalId: product.externalId,
        title: product.title,
        handle: product.handle,
        description: descriptionOf.get(product.externalId) ?? NO_TEXT,
        vendor: product.vendor,
        productType: product.productType,
        category: product.category,
        status: product.status,
        isGiftCard: product.isGiftCard,
        tags: product.tags,
        publishedAt: iso(product.publishedAt),
        onlineStoreUrl: product.onlineStoreUrl,
        seoTitle: product.seoTitle,
        seoDescription: product.seoDescription,
        totalInventory: product.totalInventory,
        tracksInventory: product.tracksInventory,
        hasOnlyDefaultVariant: product.hasOnlyDefaultVariant,
        templateSuffix: product.templateSuffix,
        featuredMediaId: product.featuredMediaId,
        createdAt: product.sourceCreatedAt.toISOString(),
        updatedAt: product.sourceUpdatedAt.toISOString(),
        publications: asArray<ChannelPublication>(product.publications),
        metafields: asArray<StoreMetafield>(product.metafields),
        adminUrl: link(product.externalId),
        variants: product.variants.map((variant) => ({
          ...variant,
          productExternalId: product.externalId,
          price: money(variant.price),
          compareAtPrice: variant.compareAtPrice ? money(variant.compareAtPrice) : null,
          options: asArray<{ name: string; value: string }>(variant.options),
          adminUrl: link(variant.externalId, product.externalId),
        })),
        media: mediaByProduct.get(product.id) ?? [],
        collectionIds: collectionsOf.get(product.externalId) ?? [],
      }),
    );

    const inventoryLevels = levels.map(
      (row): StoreInventoryLevel => ({
        externalId: row.externalId,
        inventoryItemId: row.inventoryItemId,
        locationExternalId: row.locationExternalId,
        sku: row.sku,
        tracked: row.tracked,
        quantities: {
          ...(row.available === null ? {} : { available: row.available }),
          ...(row.onHand === null ? {} : { on_hand: row.onHand }),
          ...(row.committed === null ? {} : { committed: row.committed }),
          ...(row.incoming === null ? {} : { incoming: row.incoming }),
        },
      }),
    );

    const auditCollections = collections.map(
      (row): AuditCollection => ({
        externalId: row.externalId,
        title: row.title,
        handle: row.handle,
        description: extractFragment(row.descriptionHtml),
        sortOrder: row.sortOrder,
        templateSuffix: row.templateSuffix,
        seoTitle: row.seoTitle,
        seoDescription: row.seoDescription,
        updatedAt: row.sourceUpdatedAt.toISOString(),
        imageUrl: row.imageUrl,
        imageAlt: row.imageAlt,
        imageWidth: row.imageWidth,
        imageHeight: row.imageHeight,
        collectionType: row.collectionType,
        rules: row.rules,
        productExternalIds: row.products.map((member) => member.productExternalId),
        publications: asArray<ChannelPublication>(row.publications),
        sources: row.sources === null ? null : asArray<CollectionSource>(row.sources),
        adminUrl: link(row.externalId),
      }),
    );

    const auditArticles = articles.map(
      (row): AuditArticle => ({
        externalId: row.externalId,
        blogExternalId: row.blog.externalId,
        title: row.title,
        handle: row.handle,
        body: extractFragment(row.bodyHtml),
        summary: row.summary,
        author: row.author,
        isPublished: row.isPublished,
        publishedAt: iso(row.publishedAt),
        updatedAt: row.sourceUpdatedAt.toISOString(),
        tags: row.tags,
        imageUrl: row.imageUrl,
        imageAlt: row.imageAlt,
        imageWidth: row.imageWidth,
        imageHeight: row.imageHeight,
        seoTitle: row.seoTitle,
        seoDescription: row.seoDescription,
        adminUrl: link(row.externalId),
        blogTitle: row.blog.title,
        blogHandle: row.blog.handle,
      }),
    );

    return {
      source: SOURCE,
      storeHosts: [
        ...new Set(
          [
            shop,
            typeof primaryDomain === 'string' ? primaryDomain : null,
            integration.project.websiteUrl,
          ]
            .map(hostOf)
            .filter((host): host is string => host !== null),
        ),
      ],
      products: auditProducts,
      locations: locations.map((row) => ({
        externalId: row.externalId,
        name: row.name,
        isActive: row.isActive,
        fulfillsOnlineOrders: row.fulfillsOnlineOrders,
        countryCode: row.countryCode,
        city: row.city,
        adminUrl: link(row.externalId),
      })),
      inventoryLevels,
      collections: auditCollections,
      blogs: blogs.map((row) => ({
        externalId: row.externalId,
        title: row.title,
        handle: row.handle,
      })),
      articles: auditArticles,
      imageBytes: {},
      imageSignals: {},
      snapshotAt: iso(sync?.completedAt ?? null),
      now: now.toISOString(),
    };
  }

  /** What shoppers are told about the stock of `products`, by the product pages this audit has read. */
  async shownOffers(
    testRunId: string,
    products: readonly AuditProduct[],
  ): Promise<Map<string, ShownOffer>> {
    const snapshots = await this.prisma.pageSnapshot.findMany({
      where: { testRunId, page: { pageType: 'PRODUCT', httpStatus: 200 } },
      select: { metadata: true, page: { select: { url: true, finalUrl: true } } },
    });
    return shownOffers(
      products.map(({ handle, variants }) => ({
        handle,
        variants: variants.map(({ externalId, sku }) => ({
          externalId,
          sku,
          storefrontId: storefrontId(externalId),
        })),
      })),
      snapshots.map(({ metadata, page }) => ({
        url: page.finalUrl ?? page.url,
        // Written by PagePersistenceService in the same shape; not user input.
        products:
          (metadata as unknown as PageSnapshotMetadata | null)?.structuredData?.products ?? [],
      })),
    );
  }
}
