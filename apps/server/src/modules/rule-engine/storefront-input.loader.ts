import { Injectable } from '@nestjs/common';
import {
  CATALOG_KINDS,
  type CatalogKind,
  type ChannelPublication,
  type StoreMenu,
  type StoreMenuItem,
} from '@qa/core';
import { siteHostsFor } from '@qa/crawler';
import {
  type CatalogRecord,
  collectionHiddenBecause,
  contentHiddenBecause,
  productHiddenBecause,
  type StorefrontAuditInput,
  type StorefrontPage,
  variantPurchasable,
} from '@qa/engine';
import { adminUrl, isHomePageCollection, storefrontId } from '@qa/shopify';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

const SOURCE = 'Shopify Admin API';

const asArray = <T>(value: Prisma.JsonValue): T[] => (Array.isArray(value) ? (value as T[]) : []);
const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

/** The crawler records the platform's own resource type names (`product`, `collection`, …). */
function resourceKind(type: string | null): CatalogKind | null {
  const kind = type?.toUpperCase();
  return kind && (CATALOG_KINDS as readonly string[]).includes(kind) ? (kind as CatalogKind) : null;
}

/** Hosts of the shop itself (primary and platform domain), from the connection's shop info. */
function shopHosts(shopInfo: Prisma.JsonValue, shopDomain: string): string[] {
  const info = (shopInfo ?? {}) as { primaryDomain?: unknown; platformDomain?: unknown };
  return [info.primaryDomain, info.platformDomain, shopDomain].filter(
    (host): host is string => typeof host === 'string' && host.length > 0,
  );
}

/**
 * The reconciliation input (P8-01): this audit's crawled pages with their links, and the synced
 * admin records (with storefront visibility worked out) and navigation menus.
 */
@Injectable()
export class StorefrontInputLoader {
  constructor(private readonly prisma: PrismaService) {}

  async load(args: {
    testRunId: string;
    projectId: string;
    origin: string;
    /** False when this audit's crawl failed: menus are still judged against the records. */
    crawled: boolean;
    crawlComplete: boolean;
    now: Date;
  }): Promise<StorefrontAuditInput | null> {
    const integration = await this.prisma.projectIntegration.findUnique({
      where: { projectId: args.projectId },
      select: { shopDomain: true, shopInfo: true },
    });
    if (!integration) {
      return null;
    }
    const link = (externalId: string) => adminUrl(integration.shopDomain, externalId);
    const [records, pages, menus] = await Promise.all([
      this.records(args.projectId, args.now, link),
      args.crawled ? this.pages(args.testRunId) : Promise.resolve([]),
      this.menus(args.projectId),
    ]);
    return {
      origin: args.origin,
      siteHosts: [
        ...siteHostsFor(args.origin, shopHosts(integration.shopInfo, integration.shopDomain)),
      ],
      crawlComplete: args.crawlComplete,
      source: SOURCE,
      records,
      pages,
      menus,
    };
  }

  private async records(
    projectId: string,
    now: Date,
    link: (externalId: string) => string | null,
  ): Promise<CatalogRecord[]> {
    const [products, collections, pages, articles] = await Promise.all([
      this.prisma.product.findMany({
        where: { projectId },
        select: {
          externalId: true,
          title: true,
          handle: true,
          status: true,
          onlineStoreUrl: true,
          publications: true,
          variants: {
            select: { inventoryTracked: true, inventoryPolicy: true, inventoryQuantity: true },
          },
        },
      }),
      this.prisma.collection.findMany({
        where: { projectId },
        select: {
          externalId: true,
          title: true,
          handle: true,
          publications: true,
          products: { select: { productExternalId: true } },
        },
      }),
      this.prisma.shopPage.findMany({
        where: { projectId },
        select: {
          externalId: true,
          title: true,
          handle: true,
          isPublished: true,
          publishedAt: true,
        },
      }),
      this.prisma.article.findMany({
        where: { projectId },
        select: {
          externalId: true,
          title: true,
          handle: true,
          isPublished: true,
          publishedAt: true,
          blog: { select: { handle: true } },
        },
      }),
    ]);
    const at = now.toISOString();
    const base = (row: { externalId: string; title: string; handle: string }) => ({
      externalId: row.externalId,
      storefrontId: storefrontId(row.externalId),
      title: row.title,
      handle: row.handle,
      adminUrl: link(row.externalId),
      blogHandle: null,
      listed: true,
      liveProducts: null,
      purchasableProducts: null,
    });
    const productRecords = products.map((row) => ({
      record: {
        ...base(row),
        kind: 'PRODUCT' as const,
        listed: row.status !== 'UNLISTED',
        hiddenBecause: productHiddenBecause({
          status: row.status,
          onlineStoreUrl: row.onlineStoreUrl,
          publications: asArray<ChannelPublication>(row.publications),
        }),
      },
      purchasable: row.variants.some(variantPurchasable),
    }));
    const liveProducts = new Map(
      productRecords
        .filter(({ record }) => record.hiddenBecause === null)
        .map(({ record, purchasable }) => [record.externalId, purchasable]),
    );
    return [
      ...productRecords.map(({ record }) => record),
      ...collections.map((row): CatalogRecord => {
        const members = row.products.filter((member) => liveProducts.has(member.productExternalId));
        return {
          ...base(row),
          kind: 'COLLECTION',
          listed: !isHomePageCollection(row.handle),
          hiddenBecause: collectionHiddenBecause({
            publications: asArray<ChannelPublication>(row.publications),
          }),
          liveProducts: members.length,
          purchasableProducts: members.filter((member) =>
            liveProducts.get(member.productExternalId),
          ).length,
        };
      }),
      ...pages.map(
        (row): CatalogRecord => ({
          ...base(row),
          kind: 'PAGE',
          hiddenBecause: contentHiddenBecause(
            { isPublished: row.isPublished, publishedAt: iso(row.publishedAt) },
            at,
          ),
        }),
      ),
      ...articles.map(
        (row): CatalogRecord => ({
          ...base(row),
          kind: 'ARTICLE',
          blogHandle: row.blog.handle,
          hiddenBecause: contentHiddenBecause(
            { isPublished: row.isPublished, publishedAt: iso(row.publishedAt) },
            at,
          ),
        }),
      ),
    ];
  }

  private async pages(testRunId: string): Promise<StorefrontPage[]> {
    const snapshots = await this.prisma.pageSnapshot.findMany({
      where: { testRunId },
      select: {
        page: {
          select: {
            url: true,
            finalUrl: true,
            httpStatus: true,
            shopifyResourceType: true,
            shopifyResourceId: true,
            links: {
              where: { isInternal: true },
              select: { destinationUrl: true, anchorText: true },
            },
          },
        },
      },
    });
    return snapshots.map(({ page }) => {
      const kind = resourceKind(page.shopifyResourceType);
      return {
        url: page.url,
        finalUrl: page.finalUrl,
        status: page.httpStatus,
        resource:
          kind && page.shopifyResourceId ? { kind, storefrontId: page.shopifyResourceId } : null,
        links: page.links.map((link) => ({ url: link.destinationUrl, text: link.anchorText })),
      };
    });
  }

  private async menus(projectId: string): Promise<StoreMenu[]> {
    const rows = await this.prisma.storeMenu.findMany({
      where: { projectId },
      orderBy: [{ isDefault: 'desc' }, { handle: 'asc' }],
      select: { externalId: true, handle: true, title: true, isDefault: true, items: true },
    });
    return rows.map((row) => ({ ...row, items: asArray<StoreMenuItem>(row.items) }));
  }
}
