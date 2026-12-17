import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AssetCache,
  CAPTURE_VERSION,
  type CaptureResult,
  capturePage,
  compareScreenshots,
  thumbnail,
  toWebp,
} from '@qa/browser';
import {
  type AuditConfiguration,
  type LayoutFacts,
  layoutFactsSchema,
  namedViewports,
  QUEUES,
  type VisualRegion,
  type VisualReview,
} from '@qa/core';
import {
  UI_AI_RULES,
  UI_RULES,
  type UiAuditInput,
  type UiCapture,
  type UxReviews,
  uiFacts,
} from '@qa/engine';
import { type Job } from 'bullmq';
import { toJsonValue } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { captureKey } from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { UxReviewService } from '../ai/ux-review.service.js';
import { VisualReviewService } from '../ai/visual-review.service.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { RuleAuditService } from '../rule-engine/rule-audit.service.js';
import { BrowserPool } from './browser-pool.service.js';
import { DesignComparisonService, type DesignSession } from './design-comparison.service.js';
import { pageKeyOf } from './page-key.js';
import { StorefrontSessionService } from './storefront-session.service.js';

/** Contexts rendered in parallel per job (one Chromium, isolated contexts). */
const CONCURRENCY = 3;

interface UiAuditContext {
  testRunId: string;
  organizationId: string;
  projectId: string;
  configuration: AuditConfiguration;
}

/** Below this share of changed pixels no diff image is kept (pure noise). */
const DIFF_FLOOR = 0.0005;

/**
 * UI audits (PRD §3): render the sampled templates at every configured viewport in Chromium, store
 * WebP screenshots, compare them with their baseline and reference design, and judge what was
 * measured with the UI rule pack.
 */
@Injectable()
export class UiAuditHandler implements QueueHandler {
  readonly queue = QUEUES.uiAudit;
  private readonly logger = new Logger(UiAuditHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ModuleJobRunner,
    private readonly audit: RuleAuditService,
    private readonly browsers: BrowserPool,
    private readonly storefront: StorefrontSessionService,
    private readonly visualReview: VisualReviewService,
    private readonly uxReview: UxReviewService,
    private readonly designs: DesignComparisonService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, ({ testRunId, jobType }) => this.evaluate(testRunId, jobType));
  }

  private async evaluate(testRunId: string, jobType: string): Promise<ModuleJobOutcome> {
    const started = performance.now();
    const session = await this.storefront.open(testRunId, jobType);
    const { configuration } = session;
    const captures: UiCapture[] = [];
    let designs: DesignSession | null = null;
    try {
      const browser = await this.browsers.get();
      const cookies = await session.storefrontCookies();
      designs = await this.designs.open(session, session.sample);
      const tasks = (designs?.sample ?? session.sample).flatMap((page) =>
        namedViewports(configuration).map((viewport) => ({
          page,
          viewport: designs?.screenOf(page, viewport) ?? viewport,
        })),
      );
      // The viewports of one page render the same document: fetch it once (2 min copy).
      const documentCache = new AssetCache(64 * 1024 * 1024, 120_000);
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
            proxyUrl: session.proxyUrl,
            isAllowedHost: session.isAllowedHost,
            userAgent: session.userAgent,
            cookies,
            gate: this.browsers.gate,
            assetCache: this.browsers.assetCache,
            documentCache,
            wait: session.wait,
            maskSelectors: configuration.maskSelectors,
            appearance: designs?.readsAppearance ?? false,
            ...(session.storeHeaders ? { storeHeaders: session.storeHeaders } : {}),
          });
          // Encoding and comparing pictures is heavy, too.
          await this.browsers.gate.turns.share(async () => {
            const capture = await this.persist(
              testRunId,
              session.projectId,
              task.page.pageType,
              result,
            );
            captures.push({
              ...capture,
              appearance: result.appearance,
              design: (await designs?.compare(capture, result)) ?? null,
            });
          });
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker));
    } finally {
      await session.close();
    }
    captures.sort(
      (a, b) => a.pageUrl.localeCompare(b.pageUrl) || b.viewport.width - a.viewport.width,
    );
    const context = {
      testRunId,
      organizationId: session.organizationId,
      projectId: session.projectId,
      configuration,
    };
    const [read, uxReviews] = await Promise.all([
      this.withReadings(captures, context),
      this.uxReviews(captures, context),
    ]);
    const input: UiAuditInput = {
      captures: read,
      now: new Date().toISOString(),
      uxReviews,
      design: designs ? { tokens: designs.tokens } : null,
    };
    return this.audit.execute({
      context,
      module: 'UI',
      rules: uxReviews ? [...UI_RULES, ...UI_AI_RULES] : UI_RULES,
      input,
      // Sampled pages only: issues on pages outside this sample stay open until re-checked.
      complete: false,
      facts: () => uiFacts(input, performance.now() - started),
    });
  }

  /**
   * The AI's reading of pages that changed against their baseline (P12-03, D-070), when the audit
   * keeps AI on: it goes along with the visual-change findings as evidence. Readings are extra:
   * without them the findings are the same.
   */
  private async withReadings(captures: UiCapture[], context: UiAuditContext): Promise<UiCapture[]> {
    if (!context.configuration.enableAiAnalysis || !this.visualReview.enabled) {
      return captures;
    }
    const readings = await this.visualReview
      .review(
        captures,
        {
          organizationId: context.organizationId,
          projectId: context.projectId,
          testRunId: context.testRunId,
        },
        context.configuration.rules,
      )
      .catch((error: unknown) => {
        this.logger.warn({ testRunId: context.testRunId, error }, 'Visual readings failed');
        return new Map<string, VisualReview>();
      });
    return captures.map((capture) => {
      const review = readings.get(capture.id);
      return review && capture.visual
        ? { ...capture, visual: { ...capture.visual, review } }
        : capture;
    });
  }

  /**
   * The AI UX review of first screens (P12-03, D-071), only when the project opted in on top of AI
   * analysis. Null means its rules don't run, so earlier remarks stay as they are.
   */
  private async uxReviews(
    captures: UiCapture[],
    { configuration, ...scope }: UiAuditContext,
  ): Promise<UxReviews | null> {
    if (
      !configuration.enableAiAnalysis ||
      !configuration.enableAiUxReview ||
      !this.uxReview.enabled
    ) {
      return null;
    }
    return this.uxReview.review(captures, scope).catch((error: unknown) => {
      this.logger.warn({ testRunId: scope.testRunId, error }, 'AI UX review failed');
      return null;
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
      const screenshotKey = captureKey({ projectId, testRunId }, row.id, 'full');
      const thumbnailKey = captureKey({ projectId, testRunId }, row.id, 'thumb');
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
      select: { testRunId: true, screenshotKey: true, layout: true },
    });
    const image = reference?.screenshotKey ? await this.storage.get(reference.screenshotKey) : null;
    const before = layoutFactsSchema.safeParse(reference?.layout);
    if (
      !reference ||
      !image ||
      !before.success ||
      before.data.captureVersion !== CAPTURE_VERSION ||
      before.data.viewport.width !== result.viewport.width
    ) {
      // The baseline's files expired, or we photographed pages in another way then, or on a screen of
      // another width (the design's): start over from this capture. What changes wouldn't be the store.
      await this.prisma.visualBaseline.update({
        where: { projectId_pageKey_viewport: key },
        data: { captureId, acceptedById: null, acceptedAt: new Date() },
      });
      return null;
    }
    // Compared at device resolution; boxes are kept in CSS px like every other box.
    const dpr = result.layout?.viewport.dpr ?? 1;
    const inPixels = (masks: LayoutFacts['masks']) =>
      masks.map(({ x, y, width, height }) => ({
        x: x * dpr,
        y: y * dpr,
        width: width * dpr,
        height: height * dpr,
      }));
    const comparison = await compareScreenshots(image, webp, {
      masks: { before: inPixels(before.data.masks), now: inPixels(result.layout?.masks ?? []) },
    });
    const diffKey =
      comparison.changedRatio > DIFF_FLOOR
        ? captureKey({ projectId, testRunId }, captureId, 'diff')
        : null;
    if (diffKey) {
      await this.storage.put(diffKey, comparison.diff, 'image/webp');
    }
    const regions: VisualRegion[] = comparison.regions.map((region) => ({
      x: Math.round(region.x / dpr),
      y: Math.round(region.y / dpr),
      width: Math.round(region.width / dpr),
      height: Math.round(region.height / dpr),
      changedPixels: region.changedPixels,
    }));
    await this.prisma.uiCapture.update({
      where: { id: captureId },
      data: {
        baselineCaptureId: baseline.captureId,
        visualChangedRatio: comparison.changedRatio,
        diffKey,
        visualRegions: diffKey ? toJsonValue(regions) : Prisma.DbNull,
        visualReview: Prisma.DbNull,
      },
    });
    return {
      baselineCaptureId: baseline.captureId,
      baselineTestRunId: reference.testRunId,
      changedRatio: comparison.changedRatio,
    };
  }
}
