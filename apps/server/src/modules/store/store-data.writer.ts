import type {
  ChannelPublication,
  CollectionSource,
  StoreArticle,
  StoreBlog,
  StoreCollection,
  StoreInventoryLevel,
  StoreLocation,
  StoreMenu,
  StorePage,
} from '@qa/core';
import type { MappedProduct, StoreSyncSink } from '@qa/shopify';
import { toJsonValue } from '../../common/prisma/json.js';
import type { PrismaService } from '../../common/prisma/prisma.service.js';

const TRANSACTION_TIMEOUT_MS = 60_000;
const date = (value: string | null): Date | null => (value ? new Date(value) : null);

const isPublication = (value: unknown): value is ChannelPublication =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { channelId?: unknown }).channelId === 'string';

const publicationsOf = (value: unknown): ChannelPublication[] =>
  Array.isArray(value) ? value.filter(isPublication) : [];

/**
 * Persists one sync's batches into the store tables (PRD §11.5–11.7). Every row records the sync
 * that last saw it and when, so after a *full* sync `prune()` removes whatever the store no longer has.
 */
export class StoreDataWriter implements StoreSyncSink {
  private readonly now = new Date();

  constructor(
    private readonly prisma: PrismaService,
    private readonly projectId: string,
    private readonly syncRunId: string,
  ) {}

  private get stamp() {
    return { lastSyncRunId: this.syncRunId, lastSyncedAt: this.now };
  }

  async locations(items: StoreLocation[]): Promise<void> {
    await this.prisma.$transaction(
      items.map((location) => {
        const data = {
          name: location.name,
          isActive: location.isActive,
          fulfillsOnlineOrders: location.fulfillsOnlineOrders,
          countryCode: location.countryCode,
          city: location.city,
          ...this.stamp,
        };
        return this.prisma.location.upsert({
          where: {
            projectId_externalId: { projectId: this.projectId, externalId: location.externalId },
          },
          create: { projectId: this.projectId, externalId: location.externalId, ...data },
          update: data,
        });
      }),
    );
  }

  async products(items: MappedProduct[]): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        for (const { product, variants, media } of items) {
          const data = {
            title: product.title,
            handle: product.handle,
            descriptionHtml: product.descriptionHtml,
            vendor: product.vendor,
            productType: product.productType,
            category: product.category,
            status: product.status,
            isGiftCard: product.isGiftCard,
            tags: product.tags,
            publishedAt: date(product.publishedAt),
            onlineStoreUrl: product.onlineStoreUrl,
            seoTitle: product.seoTitle,
            seoDescription: product.seoDescription,
            totalInventory: product.totalInventory,
            tracksInventory: product.tracksInventory,
            hasOnlyDefaultVariant: product.hasOnlyDefaultVariant,
            templateSuffix: product.templateSuffix,
            featuredMediaId: product.featuredMediaId,
            publications: toJsonValue(product.publications),
            metafields: toJsonValue(product.metafields),
            sourceCreatedAt: new Date(product.createdAt),
            sourceUpdatedAt: new Date(product.updatedAt),
            ...this.stamp,
          };
          const row = await tx.product.upsert({
            where: {
              projectId_externalId: { projectId: this.projectId, externalId: product.externalId },
            },
            create: { projectId: this.projectId, externalId: product.externalId, ...data },
            update: data,
            select: { id: true },
          });
          for (const variant of variants) {
            const variantData = {
              productId: row.id,
              title: variant.title,
              sku: variant.sku,
              barcode: variant.barcode,
              price: variant.price,
              compareAtPrice: variant.compareAtPrice,
              taxable: variant.taxable,
              inventoryPolicy: variant.inventoryPolicy,
              inventoryQuantity: variant.inventoryQuantity,
              position: variant.position,
              options: toJsonValue(variant.options),
              inventoryItemId: variant.inventoryItemId,
              inventoryTracked: variant.inventoryTracked,
              requiresShipping: variant.requiresShipping,
              ...this.stamp,
            };
            await tx.productVariant.upsert({
              where: {
                projectId_externalId: { projectId: this.projectId, externalId: variant.externalId },
              },
              create: { projectId: this.projectId, externalId: variant.externalId, ...variantData },
              update: variantData,
            });
          }
          for (const item of media) {
            const mediaData = {
              productId: row.id,
              mediaType: item.mediaType,
              altText: item.alt,
              status: item.status,
              sourceUrl: item.url,
              width: item.width,
              height: item.height,
              position: item.position,
              ...this.stamp,
            };
            await tx.productMedia.upsert({
              where: {
                projectId_externalId: { projectId: this.projectId, externalId: item.externalId },
              },
              create: { projectId: this.projectId, externalId: item.externalId, ...mediaData },
              update: mediaData,
            });
          }
        }
      },
      { timeout: TRANSACTION_TIMEOUT_MS },
    );
  }

  async inventoryLevels(items: StoreInventoryLevel[]): Promise<void> {
    await this.prisma.$transaction(
      items.map((level) => {
        const data = {
          inventoryItemId: level.inventoryItemId,
          locationExternalId: level.locationExternalId,
          sku: level.sku,
          tracked: level.tracked,
          available: level.quantities.available ?? null,
          onHand: level.quantities.on_hand ?? null,
          committed: level.quantities.committed ?? null,
          incoming: level.quantities.incoming ?? null,
          lastSyncRunId: this.syncRunId,
          capturedAt: this.now,
        };
        return this.prisma.inventoryLevel.upsert({
          where: {
            projectId_externalId: { projectId: this.projectId, externalId: level.externalId },
          },
          create: { projectId: this.projectId, externalId: level.externalId, ...data },
          update: data,
        });
      }),
    );
  }

  async collections(items: StoreCollection[]): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        for (const collection of items) {
          const data = {
            title: collection.title,
            handle: collection.handle,
            descriptionHtml: collection.descriptionHtml,
            sortOrder: collection.sortOrder,
            templateSuffix: collection.templateSuffix,
            seoTitle: collection.seoTitle,
            seoDescription: collection.seoDescription,
            imageUrl: collection.imageUrl,
            imageAlt: collection.imageAlt,
            imageWidth: collection.imageWidth,
            imageHeight: collection.imageHeight,
            collectionType: collection.collectionType,
            rules: collection.rules === null ? undefined : toJsonValue(collection.rules as object),
            publications: toJsonValue(collection.publications),
            productCount: collection.productExternalIds.length,
            sourceUpdatedAt: new Date(collection.updatedAt),
            ...this.stamp,
          };
          const row = await tx.collection.upsert({
            where: {
              projectId_externalId: {
                projectId: this.projectId,
                externalId: collection.externalId,
              },
            },
            create: { projectId: this.projectId, externalId: collection.externalId, ...data },
            update: data,
            select: { id: true },
          });
          // Membership is a snapshot: replace it wholesale.
          await tx.collectionProduct.deleteMany({ where: { collectionId: row.id } });
          await tx.collectionProduct.createMany({
            data: collection.productExternalIds.map((productExternalId, index) => ({
              projectId: this.projectId,
              collectionId: row.id,
              productExternalId,
              position: index + 1,
            })),
            skipDuplicates: true,
          });
        }
      },
      { timeout: TRANSACTION_TIMEOUT_MS },
    );
  }

  /**
   * Membership sources of collections written by this sync. They also settle the collection type:
   * collections using the 2026-07 model need not expose a legacy rule set.
   */
  async collectionSources(
    items: { collectionExternalId: string; sources: CollectionSource[] }[],
  ): Promise<void> {
    await this.prisma.$transaction(
      items.map(({ collectionExternalId, sources }) => {
        const automated = sources.some(
          (source) =>
            source.kind === 'SUB_COLLECTIONS' ||
            (source.kind === 'CONDITIONS' && source.conditions.length > 0),
        );
        const known = sources.every((source) => source.kind !== 'UNKNOWN');
        return this.prisma.collection.updateMany({
          where: { projectId: this.projectId, externalId: collectionExternalId },
          data: {
            sources: toJsonValue(sources),
            ...(automated || known ? { collectionType: automated ? 'SMART' : 'MANUAL' } : {}),
          },
        });
      }),
    );
  }

  async blogs(items: { blog: StoreBlog; articles: StoreArticle[] }[]): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        for (const { blog, articles } of items) {
          const blogData = { title: blog.title, handle: blog.handle, ...this.stamp };
          const row = await tx.blog.upsert({
            where: {
              projectId_externalId: { projectId: this.projectId, externalId: blog.externalId },
            },
            create: { projectId: this.projectId, externalId: blog.externalId, ...blogData },
            update: blogData,
            select: { id: true },
          });
          for (const article of articles) {
            const data = {
              blogId: row.id,
              title: article.title,
              handle: article.handle,
              bodyHtml: article.bodyHtml,
              summary: article.summary,
              author: article.author,
              isPublished: article.isPublished,
              publishedAt: date(article.publishedAt),
              tags: article.tags,
              imageUrl: article.imageUrl,
              imageAlt: article.imageAlt,
              imageWidth: article.imageWidth,
              imageHeight: article.imageHeight,
              seoTitle: article.seoTitle,
              seoDescription: article.seoDescription,
              sourceUpdatedAt: new Date(article.updatedAt),
              ...this.stamp,
            };
            await tx.article.upsert({
              where: {
                projectId_externalId: { projectId: this.projectId, externalId: article.externalId },
              },
              create: { projectId: this.projectId, externalId: article.externalId, ...data },
              update: data,
            });
          }
        }
      },
      { timeout: TRANSACTION_TIMEOUT_MS },
    );
  }

  async pages(items: StorePage[]): Promise<void> {
    await this.prisma.$transaction(
      items.map((page) => {
        const data = {
          title: page.title,
          handle: page.handle,
          bodyHtml: page.bodyHtml,
          bodySummary: page.bodySummary,
          isPublished: page.isPublished,
          publishedAt: date(page.publishedAt),
          templateSuffix: page.templateSuffix,
          sourceUpdatedAt: new Date(page.updatedAt),
          ...this.stamp,
        };
        return this.prisma.shopPage.upsert({
          where: {
            projectId_externalId: { projectId: this.projectId, externalId: page.externalId },
          },
          create: { projectId: this.projectId, externalId: page.externalId, ...data },
          update: data,
        });
      }),
    );
  }

  async menus(items: StoreMenu[]): Promise<void> {
    await this.prisma.$transaction(
      items.map((menu) => {
        const data = {
          handle: menu.handle,
          title: menu.title,
          isDefault: menu.isDefault,
          items: toJsonValue(menu.items),
          ...this.stamp,
        };
        return this.prisma.storeMenu.upsert({
          where: {
            projectId_externalId: { projectId: this.projectId, externalId: menu.externalId },
          },
          create: { projectId: this.projectId, externalId: menu.externalId, ...data },
          update: data,
        });
      }),
    );
  }

  /**
   * Names channels the platform left unnamed. API 2026-10 returns the catalog title for a
   * product's publication but not for a collection's, though both point at the same publication
   * (D-043): the name comes from any record whose copy of that publication carries it.
   */
  async nameChannels(): Promise<void> {
    const where = { projectId: this.projectId };
    const [products, collections] = await Promise.all([
      this.prisma.product.findMany({ where, select: { publications: true } }),
      this.prisma.collection.findMany({ where, select: { id: true, publications: true } }),
    ]);
    const names = new Map<string, string>();
    for (const row of [...products, ...collections]) {
      for (const publication of publicationsOf(row.publications)) {
        if (publication.channelName) {
          names.set(publication.channelId, publication.channelName);
        }
      }
    }
    const updates = collections.flatMap((row) => {
      const publications = publicationsOf(row.publications);
      if (!publications.some((entry) => !entry.channelName && names.has(entry.channelId))) {
        return [];
      }
      const named = publications.map((entry) =>
        entry.channelName ? entry : { ...entry, channelName: names.get(entry.channelId) ?? null },
      );
      return [
        this.prisma.collection.update({
          where: { id: row.id },
          data: { publications: toJsonValue(named) },
        }),
      ];
    });
    if (updates.length > 0) {
      await this.prisma.$transaction(updates);
    }
  }

  /**
   * After a complete full sync: delete everything this sync didn't see (removed in the store).
   * "Not seen" means not written since this sync started — never "written by another sync", so a
   * newer sync running concurrently can't have its fresh rows pruned by an older one finishing.
   */
  async prune(): Promise<void> {
    const stale = { projectId: this.projectId, lastSyncedAt: { lt: this.now } };
    await this.prisma.$transaction([
      this.prisma.productVariant.deleteMany({ where: stale }),
      this.prisma.productMedia.deleteMany({ where: stale }),
      this.prisma.product.deleteMany({ where: stale }),
      this.prisma.inventoryLevel.deleteMany({
        where: { projectId: this.projectId, capturedAt: { lt: this.now } },
      }),
      this.prisma.location.deleteMany({ where: stale }),
      this.prisma.collection.deleteMany({ where: stale }),
      this.prisma.article.deleteMany({ where: stale }),
      this.prisma.blog.deleteMany({ where: stale }),
      this.prisma.shopPage.deleteMany({ where: stale }),
      this.prisma.storeMenu.deleteMany({ where: stale }),
    ]);
  }
}

/** Removes every synced row of a project (disconnect / shop redact). */
export async function purgeStoreData(prisma: PrismaService, projectId: string): Promise<void> {
  const where = { projectId };
  await prisma.$transaction([
    prisma.collectionProduct.deleteMany({ where }),
    prisma.productVariant.deleteMany({ where }),
    prisma.productMedia.deleteMany({ where }),
    prisma.product.deleteMany({ where }),
    prisma.inventoryLevel.deleteMany({ where }),
    prisma.location.deleteMany({ where }),
    prisma.collection.deleteMany({ where }),
    prisma.article.deleteMany({ where }),
    prisma.blog.deleteMany({ where }),
    prisma.shopPage.deleteMany({ where }),
    prisma.storeMenu.deleteMany({ where }),
  ]);
}
