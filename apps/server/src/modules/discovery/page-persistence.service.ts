import { gzipSync } from 'node:zlib';
import { Inject, Injectable } from '@nestjs/common';
import type { PageSnapshotMetadata } from '@qa/core';
import type { CrawledPage, PageExtract } from '@qa/crawler';
import { CORS_HEADERS, RATE_LIMIT_HEADERS } from '@qa/engine';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { pageCopyKey } from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import type { AssetType, Prisma } from '../../generated/prisma/client.js';

/** Response headers worth keeping as evidence (SEO + security modules read them). */
const EVIDENCE_HEADERS = [
  ...CORS_HEADERS,
  ...RATE_LIMIT_HEADERS,
  'cache-control',
  'content-security-policy',
  'content-type',
  'permissions-policy',
  'powered-by',
  'referrer-policy',
  'server',
  'strict-transport-security',
  'x-content-type-options',
  'x-frame-options',
  'x-robots-tag',
  'x-shopid',
];

function pickHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    EVIDENCE_HEADERS.flatMap((name) => (headers[name] ? [[name, headers[name]]] : [])),
  );
}

function jsonLdType(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const type = (parsed as { '@type'?: unknown })['@type'];
  if (typeof type === 'string') {
    return type;
  }
  return Array.isArray(type) ? type.filter((t) => typeof t === 'string').join(',') : null;
}

function assetsOf(extract: PageExtract, siteHost: string): Prisma.PageAssetCreateManyInput[] {
  const thirdParty = (url: string): boolean => {
    try {
      const host = new URL(url).hostname;
      return host !== siteHost && host !== `www.${siteHost}` && `www.${host}` !== siteHost;
    } catch {
      return false;
    }
  };
  const rows: Omit<Prisma.PageAssetCreateManyInput, 'pageId'>[] = [
    ...extract.images.flatMap((image) =>
      image.src
        ? [
            {
              assetType: 'IMAGE' as AssetType,
              assetUrl: image.src,
              altText: image.alt,
              width: image.width,
              height: image.height,
              loading: image.loading,
              isThirdParty: thirdParty(image.src),
            },
          ]
        : [],
    ),
    ...extract.scripts.flatMap((script) =>
      script.src
        ? [
            {
              assetType: 'SCRIPT' as AssetType,
              assetUrl: script.src,
              isThirdParty: thirdParty(script.src),
            },
          ]
        : [],
    ),
    ...extract.stylesheets.map((href) => ({
      assetType: 'STYLESHEET' as AssetType,
      assetUrl: href,
      isThirdParty: thirdParty(href),
    })),
    ...extract.iframes.map((src) => ({
      assetType: 'IFRAME' as AssetType,
      assetUrl: src,
      isThirdParty: thirdParty(src),
    })),
  ];
  return rows as Prisma.PageAssetCreateManyInput[];
}

/** Writes one crawled page: latest page state, its links/assets, the run snapshot and raw HTML. */
@Injectable()
export class PagePersistenceService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  async save(projectId: string, testRunId: string, page: CrawledPage): Promise<void> {
    const { response, extract } = page;
    const status = response?.status ?? null;
    const noindex =
      /noindex/i.test(extract?.metaRobots ?? '') ||
      /noindex/i.test(response?.headers['x-robots-tag'] ?? '');
    const data = {
      finalUrl: response?.url ?? null,
      canonicalUrl: extract?.canonicals[0] ?? null,
      pageType: page.classification.type,
      httpStatus: status,
      depth: page.depth,
      discoveredVia: page.discoveredVia,
      inSitemap: page.inSitemap,
      isIndexable: status !== null && status >= 200 && status < 300 && !noindex,
      title: extract?.title?.slice(0, 500) ?? null,
      contentType: response?.contentType ?? null,
      responseTimeMs: response?.timing.totalMs ?? null,
      contentLength: response?.bytes ?? null,
      error: page.error ? `${page.error.code}: ${page.error.message}`.slice(0, 500) : null,
      shopifyResourceType: extract?.shopify.resourceType ?? null,
      shopifyResourceId: extract?.shopify.resourceId ?? null,
      lastCrawlRunId: testRunId,
      lastCrawledAt: new Date(),
    };
    const row = await this.prisma.page.upsert({
      where: { projectId_url: { projectId, url: page.url } },
      create: { projectId, url: page.url, ...data },
      update: data,
      select: { id: true },
    });

    let htmlStorageKey: string | null = null;
    if (page.html) {
      htmlStorageKey = pageCopyKey({ projectId, testRunId }, row.id);
      await this.storage.put(htmlStorageKey, gzipSync(page.html), 'application/gzip');
    }

    const metadata: PageSnapshotMetadata = {
      status: response?.status ?? null,
      redirects: response?.redirects ?? [],
      redirectError: response?.redirectError ?? null,
      timing: response?.timing ?? null,
      headers: response ? pickHeaders(response.headers) : {},
      cookies: response?.cookies ?? [],
      title: extract?.title ?? null,
      titleCount: extract?.titleCount ?? 0,
      metaDescription: extract?.metaDescription ?? null,
      metaDescriptionCount: extract?.metaDescriptionCount ?? 0,
      metaRobots: extract?.metaRobots ?? null,
      canonicals: extract?.canonicals ?? [],
      hreflang: extract?.hreflang ?? [],
      htmlLang: extract?.htmlLang ?? null,
      viewport: extract?.viewport ?? null,
      headings: extract?.headings ?? [],
      wordCount: extract?.wordCount ?? 0,
      openGraph: extract?.openGraph ?? {},
      jsonLd: (extract?.jsonLd ?? []).map((block) => ({
        type: jsonLdType(block.parsed),
        valid: block.error === null,
        error: block.error,
      })),
      structuredData: extract?.structuredData ?? null,
      contentBlocks: extract?.contentBlocks ?? null,
      classificationSource: page.classification.source,
      shopify: extract
        ? {
            detected: extract.shopify.detected,
            pageType: extract.shopify.pageType,
            themeName: extract.shopify.themeName,
          }
        : null,
      bodyTruncated: response?.truncated ?? false,
    };

    const siteHost = new URL(page.url).hostname;
    await this.prisma.$transaction([
      this.prisma.pageLink.deleteMany({ where: { pageId: row.id } }),
      this.prisma.pageLink.createMany({
        data: (extract?.links ?? []).map((link) => ({
          projectId,
          pageId: row.id,
          destinationUrl: link.href,
          isInternal: link.internal,
          anchorText: link.text || null,
          rel: link.rel,
          nofollow: link.nofollow,
        })),
      }),
      this.prisma.pageAsset.deleteMany({ where: { pageId: row.id } }),
      this.prisma.pageAsset.createMany({
        data: extract
          ? assetsOf(extract, siteHost).map((asset) => ({ ...asset, pageId: row.id }))
          : [],
      }),
      this.prisma.pageSnapshot.upsert({
        where: { pageId_testRunId: { pageId: row.id, testRunId } },
        create: { pageId: row.id, testRunId, htmlStorageKey, metadata: toJsonObject(metadata) },
        update: { htmlStorageKey, metadata: toJsonObject(metadata), capturedAt: new Date() },
      }),
    ]);
  }

  /** Internal link targets crawled in this run get their HTTP status straight from the crawl. */
  async resolveInternalLinkStatuses(projectId: string, testRunId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE page_links AS l
      SET http_status = p.http_status, checked_at = now()
      FROM pages AS p
      WHERE l.project_id = ${projectId}::uuid
        AND l.is_internal
        AND p.project_id = ${projectId}::uuid
        AND p.url = l.destination_url
        AND p.last_crawl_run_id = ${testRunId}::uuid
        AND p.http_status IS NOT NULL`;
  }

  /** Link targets from this run's pages that still have no status (external or not crawled). */
  async uncheckedLinkTargets(
    projectId: string,
    testRunId: string,
    limit: number,
  ): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ url: string }[]>`
      SELECT DISTINCT l.destination_url AS url
      FROM page_links AS l
      JOIN pages AS p ON p.id = l.page_id
      WHERE l.project_id = ${projectId}::uuid
        AND p.last_crawl_run_id = ${testRunId}::uuid
        AND l.http_status IS NULL
      LIMIT ${limit}`;
    return rows.map((row) => row.url);
  }

  async recordLinkStatus(
    projectId: string,
    url: string,
    status: number | null,
    error: string | null,
  ): Promise<void> {
    await this.prisma.pageLink.updateMany({
      where: { projectId, destinationUrl: url, httpStatus: null },
      data: { httpStatus: status, checkError: error, checkedAt: new Date() },
    });
  }
}
