import { Inject, Injectable } from '@nestjs/common';
import {
  type CaptureResult,
  capturePage,
  compareScreenshots,
  thumbnail,
  toWebp,
} from '@qa/browser';
import {
  auditConfigurationSchema,
  layoutFactsSchema,
  QUEUES,
  resolveAuditConfiguration,
} from '@qa/core';
import { CookieJar, createSafeFetcher, siteHostsFor, unlockStorefront } from '@qa/crawler';
import { sampleTemplates, UI_RULES, type UiAuditInput, type UiCapture, uiFacts } from '@qa/engine';
import { SHOPIFY_ASSET_HOSTS } from '@qa/shopify';
import { type Job, UnrecoverableError } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { toJsonValue } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { RuleAuditService } from '../rule-engine/rule-audit.service.js';
import { BrowserPool } from './browser-pool.service.js';
import { pageKeyOf } from './page-key.js';

/** Contexts rendered in parallel per job (one Chromium, isolated contexts). */
const CONCURRENCY = 3;
const MAX_BODY_BYTES = 20 * 1024 * 1024;

export const captureArtifactKey = (
  testRunId: string,
  captureId: string,
  variant: 'full' | 'thumb' | 'diff',
) => `runs/${testRunId}/ui/${captureId}-${variant}.webp`;

/** Below this share of changed pixels no diff image is kept (pure noise). */
const DIFF_FLOOR = 0.0005;

/**
 * UI Basic (PRD §3, P5-02–P5-04): renders the sampled templates at every configured viewport in
 * Chromium, stores WebP screenshots, and judges the measured layout with the UI rule pack.
 */
@Injectable()
export class UiAuditHandler implements QueueHandler {
  readonly queue = QUEUES.uiAudit;

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ModuleJobRunner,
    private readonly audit: RuleAuditService,
    private readonly browsers: BrowserPool,
    private readonly secrets: SecretBoxService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, ({ testRunId }) => this.evaluate(testRunId));
  }

  private async evaluate(testRunId: string): Promise<ModuleJobOutcome> {
    const started = performance.now();
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        organizationId: true,
        projectId: true,
        configuration: true,
        project: { select: { websiteUrl: true, storefrontPasswordEncrypted: true } },
      },
    });
    if (!run) {
      throw new UnrecoverableError('Audit not found');
    }
    const parsed = auditConfigurationSchema.safeParse(run.configuration);
    const configuration = parsed.success ? parsed.data : resolveAuditConfiguration();
    const origin = new URL(run.project.websiteUrl).origin;
    const pages = await this.prisma.page.findMany({
      where: {
        projectId: run.projectId,
        snapshots: { some: { testRunId } },
        httpStatus: 200,
        contentType: { contains: 'html' },
      },
      select: { url: true, finalUrl: true, pageType: true, depth: true, title: true },
    });
    const sample = sampleTemplates(
      pages.map((page) => ({ ...page, url: page.finalUrl ?? page.url })),
      {
        origin,
        perPageType: configuration.samplesPerPageType,
        maxPages: configuration.maxSampledPages,
      },
    );
    const siteHosts = siteHostsFor(origin);
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      timeoutMs: 20_000,
      retries: 1,
      maxBodyBytes: MAX_BODY_BYTES,
      ...this.network,
    });
    try {
      const cookies = await this.unlockCookies(
        fetcher,
        origin,
        run.project.storefrontPasswordEncrypted,
      );
      const browser = await this.browsers.get();
      const tasks = sample.flatMap((page) =>
        configuration.viewports.map((viewport, index) => ({
          page,
          viewport: {
            name: viewport.name ?? `viewport-${index + 1}`,
            width: viewport.width,
            height: viewport.height,
          },
        })),
      );
      const captures: UiCapture[] = [];
      let next = 0;
      const worker = async () => {
        while (next < tasks.length) {
          const task = tasks[next];
          next += 1;
          if (!task) {
            continue;
          }
          const result = await capturePage(browser, {
            url: task.page.url,
            viewport: task.viewport,
            fetcher,
            isAllowedHost: (host) => siteHosts.has(host) || SHOPIFY_ASSET_HOSTS.includes(host),
            userAgent: this.config.crawlerUserAgent,
            cookies,
          });
          captures.push(await this.persist(testRunId, run.projectId, task.page.pageType, result));
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));
      captures.sort(
        (a, b) => a.pageUrl.localeCompare(b.pageUrl) || b.viewport.width - a.viewport.width,
      );
      const input: UiAuditInput = { captures, now: new Date().toISOString() };
      return this.audit.execute({
        context: {
          testRunId,
          organizationId: run.organizationId,
          projectId: run.projectId,
          configuration,
        },
        module: 'UI',
        rules: UI_RULES,
        input,
        // Sampled pages only: issues on pages outside this sample stay open until re-checked.
        complete: false,
        facts: () => uiFacts(input, performance.now() - started),
      });
    } finally {
      await fetcher.close();
    }
  }

  /** Cookies that get the browser past a storefront password (same unlock as discovery). */
  private async unlockCookies(
    fetcher: ReturnType<typeof createSafeFetcher>,
    origin: string,
    passwordEncrypted: string | null,
  ): Promise<{ name: string; value: string; url: string }[]> {
    if (!passwordEncrypted) {
      return [];
    }
    const jar = new CookieJar();
    await unlockStorefront(fetcher, origin, this.secrets.decrypt(passwordEncrypted), jar);
    return (jar.header(`${origin}/`) ?? '')
      .split(/;\s*/)
      .filter(Boolean)
      .map((pair) => {
        const index = pair.indexOf('=');
        return { name: pair.slice(0, index), value: pair.slice(index + 1), url: origin };
      });
  }

  /** Stores the screenshot (WebP + thumbnail) and the capture row; idempotent per page × viewport. */
  private async persist(
    testRunId: string,
    projectId: string,
    pageType: UiCapture['pageType'],
    result: CaptureResult,
  ): Promise<UiCapture> {
    const where = {
      testRunId_pageUrl_viewport: {
        testRunId,
        pageUrl: result.url,
        viewport: result.viewport.name,
      },
    };
    const data = {
      pageType,
      width: result.viewport.width,
      height: result.viewport.height,
      httpStatus: result.status,
      error: result.error,
      fullHeight: result.fullHeight,
      layout: result.layout ? toJsonValue(result.layout) : undefined,
      log: toJsonValue(result.log),
      durationMs: result.durationMs,
    };
    const row = await this.prisma.uiCapture.upsert({
      where,
      create: {
        testRunId,
        projectId,
        pageUrl: result.url,
        viewport: result.viewport.name,
        ...data,
      },
      update: data,
      select: { id: true },
    });
    let screenshot: UiCapture['screenshot'] = null;
    let webp: Buffer | null = null;
    if (result.screenshot) {
      const [full, thumb] = await Promise.all([
        toWebp(result.screenshot),
        thumbnail(result.screenshot),
      ]);
      webp = full.image;
      const screenshotKey = captureArtifactKey(testRunId, row.id, 'full');
      const thumbnailKey = captureArtifactKey(testRunId, row.id, 'thumb');
      await Promise.all([
        this.storage.put(screenshotKey, full.image, 'image/webp'),
        this.storage.put(thumbnailKey, thumb, 'image/webp'),
      ]);
      // Stored at device resolution (sharp on 2× screens) but sized in CSS px, the space the
      // element boxes are measured in.
      const dpr = result.layout?.viewport.dpr ?? 1;
      screenshot = { width: Math.round(full.width / dpr), height: Math.round(full.height / dpr) };
      await this.prisma.uiCapture.update({
        where: { id: row.id },
        data: {
          screenshotKey,
          thumbnailKey,
          imageWidth: screenshot.width,
          imageHeight: screenshot.height,
        },
      });
    }
    const layout = result.layout ? layoutFactsSchema.parse(result.layout) : null;
    const visual = webp
      ? await this.compareWithBaseline(testRunId, projectId, row.id, result, webp)
      : null;
    return {
      id: row.id,
      testRunId,
      pageUrl: result.url,
      pageType,
      viewport: result.viewport,
      layout,
      error: result.error,
      screenshot,
      visual,
    };
  }

  /**
   * Visual regression (P5-05): compares the stored WebP with the page × viewport's accepted
   * baseline (WebP vs WebP, so identical pages compare equal). The first capture becomes the
   * baseline; a diff image is kept only when something actually changed.
   */
  private async compareWithBaseline(
    testRunId: string,
    projectId: string,
    captureId: string,
    result: CaptureResult,
    webp: Buffer,
  ): Promise<UiCapture['visual']> {
    const key = { projectId, pageKey: pageKeyOf(result.url), viewport: result.viewport.name };
    const baseline = await this.prisma.visualBaseline.findUnique({
      where: { projectId_pageKey_viewport: key },
      select: { captureId: true },
    });
    if (!baseline) {
      await this.prisma.visualBaseline.create({ data: { ...key, captureId } });
      return null;
    }
    if (baseline.captureId === captureId) {
      return null;
    }
    const reference = await this.prisma.uiCapture.findUnique({
      where: { id: baseline.captureId },
      select: { testRunId: true, screenshotKey: true },
    });
    const image = reference?.screenshotKey ? await this.storage.get(reference.screenshotKey) : null;
    if (!reference || !image) {
      // The baseline's files expired: start over from this capture.
      await this.prisma.visualBaseline.update({
        where: { projectId_pageKey_viewport: key },
        data: { captureId, acceptedById: null, acceptedAt: new Date() },
      });
      return null;
    }
    const comparison = await compareScreenshots(image, webp);
    const diffKey =
      comparison.changedRatio > DIFF_FLOOR
        ? captureArtifactKey(testRunId, captureId, 'diff')
        : null;
    if (diffKey) {
      await this.storage.put(diffKey, comparison.diff, 'image/webp');
    }
    await this.prisma.uiCapture.update({
      where: { id: captureId },
      data: {
        baselineCaptureId: baseline.captureId,
        visualChangedRatio: comparison.changedRatio,
        diffKey,
      },
    });
    return {
      baselineCaptureId: baseline.captureId,
      baselineTestRunId: reference.testRunId,
      changedRatio: comparison.changedRatio,
    };
  }
}
