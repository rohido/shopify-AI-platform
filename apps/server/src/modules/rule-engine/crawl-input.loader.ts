import { Injectable } from '@nestjs/common';
import {
  type AuditConfiguration,
  auditConfigurationSchema,
  DISCOVERY_JOB_TYPE,
  type DiscoveryResult,
  discoveryResultSchema,
  type PageSnapshotMetadata,
  resolveAuditConfiguration,
} from '@qa/core';
import { siteHostsFor } from '@qa/crawler';
import {
  type AuditPage,
  type AuditResource,
  type CrawlAuditInput,
  detectPlatformHosting,
} from '@qa/engine';
import { UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/** Everything an audit module needs about one run, loaded once per module job. */
export interface AuditRunContext {
  testRunId: string;
  organizationId: string;
  projectId: string;
  configuration: AuditConfiguration;
  discovery: DiscoveryResult;
  /** Crawl-based rule input; transport probes and secrets are added by the modules that need them. */
  input: CrawlAuditInput;
  /** Stored raw HTML per crawled URL (gzipped, in artifact storage). */
  htmlKeys: ReadonlyMap<string, string>;
}

/**
 * Turns a run's persisted crawl (snapshots, links, assets, discovery result) into the normalized
 * input the pure rule engine expects.
 */
@Injectable()
export class CrawlInputLoader {
  constructor(private readonly prisma: PrismaService) {}

  async load(testRunId: string): Promise<AuditRunContext> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        organizationId: true,
        projectId: true,
        configuration: true,
        project: { select: { websiteUrl: true } },
        jobs: { where: { jobType: DISCOVERY_JOB_TYPE }, select: { result: true } },
      },
    });
    if (!run) {
      throw new UnrecoverableError('Audit not found');
    }
    const discovery = discoveryResultSchema.safeParse(run.jobs[0]?.result);
    if (!discovery.success) {
      throw new UnrecoverableError('Page discovery results are missing for this audit');
    }
    const configuration = auditConfigurationSchema.safeParse(run.configuration);
    const pages = await this.loadPages(testRunId);
    const origin = new URL(run.project.websiteUrl).origin;
    const { robots } = discovery.data;
    return {
      testRunId,
      organizationId: run.organizationId,
      projectId: run.projectId,
      configuration: configuration.success ? configuration.data : resolveAuditConfiguration(),
      discovery: discovery.data,
      htmlKeys: pages.htmlKeys,
      input: {
        origin,
        siteHosts: [...siteHostsFor(origin)],
        platformHosted: detectPlatformHosting(pages.pages),
        crawlComplete: discovery.data.stoppedBecause === 'COMPLETED',
        robots: {
          status: robots.status,
          found: robots.found,
          sitemaps: robots.sitemaps,
          importantPaths: robots.importantPaths,
        },
        sitemaps: discovery.data.sitemaps,
        pages: pages.pages,
        transport: null,
        secrets: [],
        now: new Date().toISOString(),
      },
    };
  }

  private async loadPages(testRunId: string) {
    const snapshots = await this.prisma.pageSnapshot.findMany({
      where: { testRunId },
      select: {
        htmlStorageKey: true,
        metadata: true,
        page: {
          select: {
            id: true,
            url: true,
            finalUrl: true,
            pageType: true,
            httpStatus: true,
            depth: true,
            inSitemap: true,
            contentType: true,
            error: true,
          },
        },
      },
      orderBy: { capturedAt: 'asc' },
    });
    const pageIds = snapshots.map((snapshot) => snapshot.page.id);
    const [links, assets] = await Promise.all([
      this.prisma.pageLink.findMany({
        where: { pageId: { in: pageIds } },
        select: {
          pageId: true,
          destinationUrl: true,
          isInternal: true,
          nofollow: true,
          httpStatus: true,
          checkError: true,
          anchorText: true,
        },
      }),
      this.prisma.pageAsset.findMany({
        where: { pageId: { in: pageIds } },
        select: {
          pageId: true,
          assetType: true,
          assetUrl: true,
          altText: true,
          width: true,
          height: true,
          isThirdParty: true,
        },
      }),
    ]);
    const linksByPage = groupByPage(links);
    const assetsByPage = groupByPage(assets);
    const htmlKeys = new Map<string, string>();

    const pages: AuditPage[] = snapshots.map(({ page, metadata, htmlStorageKey }) => {
      if (htmlStorageKey) {
        htmlKeys.set(page.url, htmlStorageKey);
      }
      const pageAssets = assetsByPage.get(page.id) ?? [];
      return {
        url: page.url,
        finalUrl: page.finalUrl,
        pageType: page.pageType,
        status: page.httpStatus,
        depth: page.depth,
        inSitemap: page.inSitemap,
        contentType: page.contentType,
        error: page.error,
        parsed: htmlStorageKey !== null,
        // Written by PagePersistenceService in the same shape; not user input.
        meta: metadata as unknown as PageSnapshotMetadata,
        links: (linksByPage.get(page.id) ?? []).map((link) => ({
          href: link.destinationUrl,
          internal: link.isInternal,
          nofollow: link.nofollow,
          status: link.httpStatus,
          checkError: link.checkError,
          text: link.anchorText,
        })),
        images: pageAssets
          .filter((asset) => asset.assetType === 'IMAGE')
          .map((asset) => ({
            src: asset.assetUrl,
            alt: asset.altText,
            width: asset.width,
            height: asset.height,
          })),
        resources: pageAssets.flatMap((asset): AuditResource[] =>
          asset.assetType === 'SCRIPT' ||
          asset.assetType === 'STYLESHEET' ||
          asset.assetType === 'IFRAME' ||
          asset.assetType === 'IMAGE'
            ? [{ url: asset.assetUrl, type: asset.assetType, thirdParty: asset.isThirdParty }]
            : [],
        ),
      };
    });
    return { pages, htmlKeys };
  }
}

function groupByPage<T extends { pageId: string }>(rows: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const list = groups.get(row.pageId);
    if (list) {
      list.push(row);
    } else {
      groups.set(row.pageId, [row]);
    }
  }
  return groups;
}
