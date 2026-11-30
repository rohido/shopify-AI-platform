import { Injectable } from '@nestjs/common';
import type {
  ListStoreItemsQuery,
  ListStoreProductsQuery,
  Paginated,
  StoreArticleDto,
  StoreCollectionDto,
  StoreLocationDto,
  StorePageDto,
  StoreProductDto,
} from '@qa/core';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';

const contains = (q: string) => ({ contains: q, mode: 'insensitive' as const });
const iso = (value: Date | null) => value?.toISOString() ?? null;

/** Store data browser (P3 UI): what the last sync saw, paginated and searchable. */
@Injectable()
export class StoreDataService {
  constructor(private readonly prisma: PrismaService) {}

  async products(
    organizationId: string,
    projectId: string,
    query: ListStoreProductsQuery,
  ): Promise<Paginated<StoreProductDto>> {
    await this.assertProject(organizationId, projectId);
    const where = {
      projectId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.q
        ? {
            OR: [
              { title: contains(query.q) },
              { handle: contains(query.q) },
              { vendor: contains(query.q) },
            ],
          }
        : {}),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          externalId: true,
          title: true,
          handle: true,
          status: true,
          vendor: true,
          productType: true,
          totalInventory: true,
          onlineStoreUrl: true,
          sourceUpdatedAt: true,
          _count: { select: { variants: true, media: true } },
        },
      }),
    ]);
    return {
      total,
      page: query.page,
      pageSize: query.pageSize,
      items: rows.map(({ _count, sourceUpdatedAt, ...row }) => ({
        ...row,
        variantCount: _count.variants,
        mediaCount: _count.media,
        updatedAt: sourceUpdatedAt.toISOString(),
      })),
    };
  }

  async collections(
    organizationId: string,
    projectId: string,
    query: ListStoreItemsQuery,
  ): Promise<Paginated<StoreCollectionDto>> {
    await this.assertProject(organizationId, projectId);
    const where = {
      projectId,
      ...(query.q ? { OR: [{ title: contains(query.q) }, { handle: contains(query.q) }] } : {}),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.collection.count({ where }),
      this.prisma.collection.findMany({
        where,
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          externalId: true,
          title: true,
          handle: true,
          collectionType: true,
          productCount: true,
          sourceUpdatedAt: true,
        },
      }),
    ]);
    return {
      total,
      page: query.page,
      pageSize: query.pageSize,
      items: rows.map(({ sourceUpdatedAt, ...row }) => ({
        ...row,
        updatedAt: sourceUpdatedAt.toISOString(),
      })),
    };
  }

  async articles(
    organizationId: string,
    projectId: string,
    query: ListStoreItemsQuery,
  ): Promise<Paginated<StoreArticleDto>> {
    await this.assertProject(organizationId, projectId);
    const where = {
      projectId,
      ...(query.q ? { OR: [{ title: contains(query.q) }, { handle: contains(query.q) }] } : {}),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.article.count({ where }),
      this.prisma.article.findMany({
        where,
        orderBy: [{ sourceUpdatedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          externalId: true,
          title: true,
          handle: true,
          author: true,
          isPublished: true,
          publishedAt: true,
          sourceUpdatedAt: true,
          blog: { select: { title: true } },
        },
      }),
    ]);
    return {
      total,
      page: query.page,
      pageSize: query.pageSize,
      items: rows.map(({ blog, publishedAt, sourceUpdatedAt, ...row }) => ({
        ...row,
        blogTitle: blog.title,
        publishedAt: iso(publishedAt),
        updatedAt: sourceUpdatedAt.toISOString(),
      })),
    };
  }

  async pages(
    organizationId: string,
    projectId: string,
    query: ListStoreItemsQuery,
  ): Promise<Paginated<StorePageDto>> {
    await this.assertProject(organizationId, projectId);
    const where = {
      projectId,
      ...(query.q ? { OR: [{ title: contains(query.q) }, { handle: contains(query.q) }] } : {}),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.shopPage.count({ where }),
      this.prisma.shopPage.findMany({
        where,
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          externalId: true,
          title: true,
          handle: true,
          isPublished: true,
          publishedAt: true,
          sourceUpdatedAt: true,
        },
      }),
    ]);
    return {
      total,
      page: query.page,
      pageSize: query.pageSize,
      items: rows.map(({ publishedAt, sourceUpdatedAt, ...row }) => ({
        ...row,
        publishedAt: iso(publishedAt),
        updatedAt: sourceUpdatedAt.toISOString(),
      })),
    };
  }

  async locations(organizationId: string, projectId: string): Promise<StoreLocationDto[]> {
    await this.assertProject(organizationId, projectId);
    const [rows, levels] = await Promise.all([
      this.prisma.location.findMany({ where: { projectId }, orderBy: [{ name: 'asc' }] }),
      this.prisma.inventoryLevel.groupBy({
        by: ['locationExternalId'],
        where: { projectId },
        _count: { _all: true },
      }),
    ]);
    const counts = new Map(levels.map((level) => [level.locationExternalId, level._count._all]));
    return rows.map((row) => ({
      id: row.id,
      externalId: row.externalId,
      name: row.name,
      isActive: row.isActive,
      fulfillsOnlineOrders: row.fulfillsOnlineOrders,
      countryCode: row.countryCode,
      city: row.city,
      inventoryLevelCount: counts.get(row.externalId) ?? 0,
    }));
  }

  private async assertProject(organizationId: string, projectId: string): Promise<void> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
  }
}
