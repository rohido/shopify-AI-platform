import { Injectable } from '@nestjs/common';
import type {
  ListPagesQuery,
  PageDetailDto,
  PageSnapshotMetadata,
  PageSummaryDto,
  Paginated,
} from '@qa/core';
import { AppError } from '../../common/errors/app-error.js';
import { pages } from '../../common/http/csv.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

const MAX_DETAIL_ROWS = 500;

const summarySelect = {
  id: true,
  url: true,
  finalUrl: true,
  pageType: true,
  httpStatus: true,
  depth: true,
  discoveredVia: true,
  inSitemap: true,
  isIndexable: true,
  title: true,
  responseTimeMs: true,
  error: true,
  lastCrawledAt: true,
} as const satisfies Prisma.PageSelect;

type SummaryRow = Prisma.PageGetPayload<{ select: typeof summarySelect }>;

function toSummary(row: SummaryRow): PageSummaryDto {
  return { ...row, lastCrawledAt: row.lastCrawledAt?.toISOString() ?? null };
}

function statusFilter(status: ListPagesQuery['status']): Prisma.PageWhereInput {
  switch (status) {
    case '2xx':
      return { httpStatus: { gte: 200, lt: 300 } };
    case '3xx':
      return { httpStatus: { gte: 300, lt: 400 } };
    case '4xx':
      return { httpStatus: { gte: 400, lt: 500 } };
    case '5xx':
      return { httpStatus: { gte: 500 } };
    case 'error':
      return { httpStatus: null };
    default:
      return {};
  }
}

/** Page inventory of a project's latest crawl (PRD §15.3 GET /projects/:id/pages). */
@Injectable()
export class PagesService {
  constructor(private readonly prisma: PrismaService) {}

  /** The latest crawl's page inventory as CSV rows (P6-04), streamed page by page. */
  async exportRows(organizationId: string, projectId: string): Promise<AsyncIterable<unknown[]>> {
    await this.assertProject(organizationId, projectId);
    const runId = await this.latestCrawlRunId(projectId);
    const prisma = this.prisma;
    async function* rows() {
      if (!runId) {
        return;
      }
      const source = pages((afterId, take) =>
        prisma.page.findMany({
          where: { projectId, lastCrawlRunId: runId },
          orderBy: { id: 'asc' },
          take,
          ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
          select: {
            id: true,
            url: true,
            finalUrl: true,
            pageType: true,
            httpStatus: true,
            depth: true,
            isIndexable: true,
            inSitemap: true,
            title: true,
            responseTimeMs: true,
            error: true,
            lastCrawledAt: true,
          },
        }),
      );
      for await (const page of source) {
        yield [
          page.url,
          page.finalUrl,
          page.pageType,
          page.httpStatus,
          page.depth,
          page.isIndexable,
          page.inSitemap,
          page.title,
          page.responseTimeMs,
          page.error,
          page.lastCrawledAt,
        ];
      }
    }
    return rows();
  }

  async list(
    organizationId: string,
    projectId: string,
    query: ListPagesQuery,
  ): Promise<Paginated<PageSummaryDto>> {
    await this.assertProject(organizationId, projectId);
    const runId = await this.latestCrawlRunId(projectId);
    if (!runId) {
      return { items: [], total: 0, page: query.page, pageSize: query.pageSize };
    }
    const where: Prisma.PageWhereInput = {
      projectId,
      lastCrawlRunId: runId,
      ...(query.type ? { pageType: query.type } : {}),
      ...statusFilter(query.status),
      ...(query.q
        ? {
            OR: [
              { url: { contains: query.q, mode: 'insensitive' } },
              { title: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.page.count({ where }),
      this.prisma.page.findMany({
        where,
        select: summarySelect,
        orderBy: [{ depth: 'asc' }, { url: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return { items: rows.map(toSummary), total, page: query.page, pageSize: query.pageSize };
  }

  async get(organizationId: string, projectId: string, pageId: string): Promise<PageDetailDto> {
    await this.assertProject(organizationId, projectId);
    const page = await this.prisma.page.findFirst({
      where: { id: pageId, projectId },
      select: {
        ...summarySelect,
        canonicalUrl: true,
        contentType: true,
        contentLength: true,
        shopifyResourceType: true,
        shopifyResourceId: true,
        lastCrawlRunId: true,
      },
    });
    if (!page) {
      throw AppError.notFound('Page');
    }
    const [snapshot, links, inboundLinkCount, assets] = await Promise.all([
      page.lastCrawlRunId
        ? this.prisma.pageSnapshot.findUnique({
            where: { pageId_testRunId: { pageId, testRunId: page.lastCrawlRunId } },
            select: { testRunId: true, capturedAt: true, metadata: true },
          })
        : null,
      this.prisma.pageLink.findMany({
        where: { pageId },
        select: {
          destinationUrl: true,
          anchorText: true,
          isInternal: true,
          nofollow: true,
          httpStatus: true,
          checkError: true,
        },
        orderBy: { id: 'asc' },
        take: MAX_DETAIL_ROWS,
      }),
      this.prisma.pageLink.count({
        where: {
          projectId,
          destinationUrl: page.url,
          page: { lastCrawlRunId: page.lastCrawlRunId },
        },
      }),
      this.prisma.pageAsset.findMany({
        where: { pageId },
        select: { assetType: true, assetUrl: true, altText: true, width: true, height: true },
        orderBy: { id: 'asc' },
        take: MAX_DETAIL_ROWS,
      }),
    ]);
    const {
      canonicalUrl,
      contentType,
      contentLength,
      shopifyResourceType,
      shopifyResourceId,
      lastCrawlRunId: _,
      ...summary
    } = page;
    return {
      ...toSummary(summary),
      canonicalUrl,
      contentType,
      contentLength,
      shopifyResource:
        shopifyResourceType || shopifyResourceId
          ? { type: shopifyResourceType, id: shopifyResourceId }
          : null,
      snapshot: snapshot
        ? {
            testRunId: snapshot.testRunId,
            capturedAt: snapshot.capturedAt.toISOString(),
            metadata: snapshot.metadata as unknown as PageSnapshotMetadata,
          }
        : null,
      outboundLinks: links,
      inboundLinkCount,
      assets,
    };
  }

  private async assertProject(organizationId: string, projectId: string): Promise<void> {
    const count = await this.prisma.project.count({
      where: { id: projectId, organizationId, deletedAt: null },
    });
    if (count === 0) {
      throw AppError.notFound('Project');
    }
  }

  private async latestCrawlRunId(projectId: string): Promise<string | null> {
    const latest = await this.prisma.page.findFirst({
      where: { projectId, lastCrawlRunId: { not: null } },
      orderBy: { lastCrawledAt: 'desc' },
      select: { lastCrawlRunId: true },
    });
    return latest?.lastCrawlRunId ?? null;
  }
}
