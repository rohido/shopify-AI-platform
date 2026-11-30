import { Injectable } from '@nestjs/common';
import type { ChannelPublication, StoreExportKind } from '@qa/core';
import { adminUrl } from '@qa/shopify';
import { AppError } from '../../common/errors/app-error.js';
import { pages } from '../../common/http/csv.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

export interface StoreExport {
  filename: string;
  header: string[];
  rows: AsyncIterable<unknown[]>;
}

const asArray = <T>(value: Prisma.JsonValue): T[] => (Array.isArray(value) ? (value as T[]) : []);
const published = (value: Prisma.JsonValue): string =>
  asArray<ChannelPublication>(value)
    .filter((publication) => publication.isPublished)
    .map((publication) => publication.channelName ?? publication.channelId)
    .join('; ');
const money = (value: Prisma.Decimal | null): string | null =>
  value ? value.toFixed(Math.max(2, value.decimalPlaces())) : null;

/**
 * Store data as CSV (P4-08): products, variants, inventory, collections and articles of the last
 * sync, streamed page by page so a 50k-variant store never sits in memory.
 */
@Injectable()
export class StoreExportService {
  constructor(private readonly prisma: PrismaService) {}

  async open(
    organizationId: string,
    projectId: string,
    kind: StoreExportKind,
  ): Promise<StoreExport> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { integration: { select: { shopDomain: true } } },
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
    const shop = project.integration?.shopDomain ?? null;
    const link = (externalId: string, productExternalId?: string) =>
      shop ? adminUrl(shop, externalId, productExternalId) : null;
    const exporters: Record<StoreExportKind, () => StoreExport> = {
      products: () => this.products(projectId, link),
      variants: () => this.variants(projectId, link),
      inventory: () => this.inventory(projectId),
      collections: () => this.collections(projectId, link),
      articles: () => this.articles(projectId, link),
    };
    return exporters[kind]();
  }

  private products(projectId: string, link: (externalId: string) => string | null): StoreExport {
    const prisma = this.prisma;
    async function* rows() {
      const source = pages((afterId, take) =>
        prisma.product.findMany({
          where: { projectId },
          orderBy: { id: 'asc' },
          take,
          ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
          select: {
            id: true,
            externalId: true,
            title: true,
            handle: true,
            status: true,
            vendor: true,
            productType: true,
            category: true,
            tags: true,
            publications: true,
            seoTitle: true,
            seoDescription: true,
            onlineStoreUrl: true,
            sourceUpdatedAt: true,
            _count: { select: { variants: true, media: true } },
          },
        }),
      );
      for await (const row of source) {
        yield [
          row.externalId,
          row.title,
          row.handle,
          row.status,
          row.vendor,
          row.productType,
          row.category,
          row.tags.join(', '),
          row._count.variants,
          row._count.media,
          published(row.publications),
          row.seoTitle,
          row.seoDescription,
          row.onlineStoreUrl,
          link(row.externalId),
          row.sourceUpdatedAt,
        ];
      }
    }
    return {
      filename: 'products.csv',
      header: [
        'product_id',
        'title',
        'handle',
        'status',
        'vendor',
        'product_type',
        'category',
        'tags',
        'variants',
        'media',
        'published_on',
        'seo_title',
        'seo_description',
        'online_store_url',
        'admin_url',
        'updated_at',
      ],
      rows: rows(),
    };
  }

  private variants(
    projectId: string,
    link: (externalId: string, productExternalId?: string) => string | null,
  ): StoreExport {
    const prisma = this.prisma;
    async function* rows() {
      const source = pages((afterId, take) =>
        prisma.productVariant.findMany({
          where: { projectId },
          orderBy: { id: 'asc' },
          take,
          ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
          select: {
            id: true,
            externalId: true,
            title: true,
            sku: true,
            barcode: true,
            price: true,
            compareAtPrice: true,
            taxable: true,
            inventoryTracked: true,
            inventoryPolicy: true,
            inventoryQuantity: true,
            options: true,
            product: { select: { externalId: true, title: true, status: true } },
          },
        }),
      );
      for await (const row of source) {
        yield [
          row.product.externalId,
          row.product.title,
          row.product.status,
          row.externalId,
          row.title,
          row.sku,
          row.barcode,
          money(row.price),
          money(row.compareAtPrice),
          row.taxable,
          row.inventoryTracked,
          row.inventoryPolicy,
          row.inventoryQuantity,
          asArray<{ name: string; value: string }>(row.options)
            .map((option) => `${option.name}: ${option.value}`)
            .join('; '),
          link(row.externalId, row.product.externalId),
        ];
      }
    }
    return {
      filename: 'variants.csv',
      header: [
        'product_id',
        'product_title',
        'product_status',
        'variant_id',
        'variant_title',
        'sku',
        'barcode',
        'price',
        'compare_at_price',
        'taxable',
        'inventory_tracked',
        'inventory_policy',
        'inventory_quantity',
        'options',
        'admin_url',
      ],
      rows: rows(),
    };
  }

  private inventory(projectId: string): StoreExport {
    const prisma = this.prisma;
    async function* rows() {
      const [locations, variants] = await Promise.all([
        prisma.location.findMany({
          where: { projectId },
          select: { externalId: true, name: true },
        }),
        prisma.productVariant.findMany({
          where: { projectId, inventoryItemId: { not: null } },
          select: { inventoryItemId: true, title: true, product: { select: { title: true } } },
        }),
      ]);
      const locationName = new Map(
        locations.map((location) => [location.externalId, location.name]),
      );
      const variantOf = new Map(variants.map((variant) => [variant.inventoryItemId, variant]));
      const source = pages((afterId, take) =>
        prisma.inventoryLevel.findMany({
          where: { projectId },
          orderBy: { id: 'asc' },
          take,
          ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
        }),
      );
      for await (const row of source) {
        const variant = variantOf.get(row.inventoryItemId);
        yield [
          row.sku,
          variant?.product.title ?? null,
          variant?.title ?? null,
          locationName.get(row.locationExternalId) ?? row.locationExternalId,
          row.tracked,
          row.available,
          row.onHand,
          row.committed,
          row.incoming,
          row.inventoryItemId,
          row.capturedAt,
        ];
      }
    }
    return {
      filename: 'inventory.csv',
      header: [
        'sku',
        'product_title',
        'variant_title',
        'location',
        'tracked',
        'available',
        'on_hand',
        'committed',
        'incoming',
        'inventory_item_id',
        'captured_at',
      ],
      rows: rows(),
    };
  }

  private collections(projectId: string, link: (externalId: string) => string | null): StoreExport {
    const prisma = this.prisma;
    async function* rows() {
      const source = pages((afterId, take) =>
        prisma.collection.findMany({
          where: { projectId },
          orderBy: { id: 'asc' },
          take,
          ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
          select: {
            id: true,
            externalId: true,
            title: true,
            handle: true,
            collectionType: true,
            productCount: true,
            publications: true,
            imageUrl: true,
            seoTitle: true,
            seoDescription: true,
            sourceUpdatedAt: true,
          },
        }),
      );
      for await (const row of source) {
        yield [
          row.externalId,
          row.title,
          row.handle,
          row.collectionType === 'SMART' ? 'automated' : 'manual',
          row.productCount,
          published(row.publications),
          row.imageUrl,
          row.seoTitle,
          row.seoDescription,
          link(row.externalId),
          row.sourceUpdatedAt,
        ];
      }
    }
    return {
      filename: 'collections.csv',
      header: [
        'collection_id',
        'title',
        'handle',
        'type',
        'products',
        'published_on',
        'image_url',
        'seo_title',
        'seo_description',
        'admin_url',
        'updated_at',
      ],
      rows: rows(),
    };
  }

  private articles(projectId: string, link: (externalId: string) => string | null): StoreExport {
    const prisma = this.prisma;
    async function* rows() {
      const source = pages((afterId, take) =>
        prisma.article.findMany({
          where: { projectId },
          orderBy: { id: 'asc' },
          take,
          ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
          select: {
            id: true,
            externalId: true,
            title: true,
            handle: true,
            author: true,
            isPublished: true,
            publishedAt: true,
            imageUrl: true,
            seoTitle: true,
            seoDescription: true,
            sourceUpdatedAt: true,
            blog: { select: { title: true } },
          },
        }),
      );
      for await (const row of source) {
        yield [
          row.externalId,
          row.blog.title,
          row.title,
          row.handle,
          row.author,
          row.isPublished,
          row.publishedAt,
          row.imageUrl,
          row.seoTitle,
          row.seoDescription,
          link(row.externalId),
          row.sourceUpdatedAt,
        ];
      }
    }
    return {
      filename: 'articles.csv',
      header: [
        'article_id',
        'blog',
        'title',
        'handle',
        'author',
        'published',
        'published_at',
        'image_url',
        'seo_title',
        'seo_description',
        'admin_url',
        'updated_at',
      ],
      rows: rows(),
    };
  }
}
