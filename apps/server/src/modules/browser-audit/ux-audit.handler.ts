import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { runUxTests, toWebp, type UxTestResult } from '@qa/browser';
import { QUEUES } from '@qa/core';
import { searchTermFrom, UX_RULES, type UxAuditInput, type UxResult, uxFacts } from '@qa/engine';
import type { Job } from 'bullmq';
import { toJsonValue } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { journeyScreenshotKey, journeyVideoKey } from '../../common/storage/artifact-keys.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { RuleAuditService } from '../rule-engine/rule-audit.service.js';
import { BrowserPool } from './browser-pool.service.js';
import { MenuLoader } from './menu.loader.js';
import { type StorefrontSession, StorefrontSessionService } from './storefront-session.service.js';
import { VariantProductsLoader } from './variant-products.loader.js';

const DESKTOP = { name: 'desktop', width: 1440, height: 900 };
const MOBILE = { name: 'mobile', width: 390, height: 844 };

/** Widest configured viewport for desktop journeys, narrowest under 600 px for mobile ones. */
function journeyViewports(session: StorefrontSession) {
  const named = session.configuration.viewports.map((viewport, index) => ({
    name: viewport.name ?? `viewport-${index + 1}`,
    width: viewport.width,
    height: viewport.height,
  }));
  const widest = [...named].sort((a, b) => b.width - a.width)[0];
  const narrowest = [...named].sort((a, b) => a.width - b.width)[0];
  return {
    desktop: widest && widest.width >= 1000 ? widest : DESKTOP,
    mobile: narrowest && narrowest.width < 600 ? narrowest : MOBILE,
  };
}

/**
 * UX Basic (PRD §4, P5-06): core shopping interactions verified by their business outcome — cart
 * state from `/cart.js`, the checkout redirect — in isolated contexts, one test at a time, never
 * submitting customer data or going past the checkout redirect (P5-07).
 */
@Injectable()
export class UxAuditHandler implements QueueHandler {
  readonly queue = QUEUES.uxAudit;

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ModuleJobRunner,
    private readonly audit: RuleAuditService,
    private readonly browsers: BrowserPool,
    private readonly storefront: StorefrontSessionService,
    private readonly variantProducts: VariantProductsLoader,
    private readonly menus: MenuLoader,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, ({ testRunId, jobType }) => this.evaluate(testRunId, jobType));
  }

  private async evaluate(testRunId: string, jobType: string): Promise<ModuleJobOutcome> {
    const started = performance.now();
    const session = await this.storefront.open(testRunId, jobType);
    let videoDir: string | null = null;
    try {
      // Journeys record into a scratch directory; only failed ones keep their video (P9-07).
      videoDir = await mkdtemp(join(tmpdir(), 'qa-ux-video-'));
      const browser = await this.browsers.get();
      const variantProducts = await this.variantProducts.load(
        testRunId,
        session.projectId,
        session.origin,
        session.sample.filter((page) => page.pageType === 'PRODUCT').map((page) => page.url),
      );
      const results = await runUxTests(
        browser,
        {
          origin: session.origin,
          pages: session.sample.map((page) => ({ url: page.url, pageType: page.pageType })),
          searchTerm: searchTermFrom(session.crawled),
          shop: session.shop,
          ...(session.paused
            ? { checkoutOff: 'The store is paused in Shopify, which switches its checkout off' }
            : {}),
          ...journeyViewports(session),
          variantProducts,
          menu: await this.menus.load(testRunId, session.projectId),
        },
        {
          proxyUrl: session.proxyUrl,
          isAllowedHost: session.isAllowedHost,
          userAgent: session.userAgent,
          cookies: await session.storefrontCookies(),
          gate: this.browsers.gate,
          assetCache: this.browsers.assetCache,
          videoDir,
          wait: session.wait,
          ...(session.storeHeaders ? { storeHeaders: session.storeHeaders } : {}),
        },
      );
      const persisted: UxResult[] = [];
      const videos = new Map<Buffer, string>();
      for (const [position, result] of results.entries()) {
        persisted.push(await this.persist(testRunId, session.projectId, result, position, videos));
      }
      const input: UxAuditInput = { results: persisted, now: new Date().toISOString() };
      return this.audit.execute({
        context: {
          testRunId,
          organizationId: session.organizationId,
          projectId: session.projectId,
          configuration: session.configuration,
        },
        module: 'UX',
        rules: UX_RULES,
        input,
        complete: false,
        facts: () => uxFacts(input, performance.now() - started),
      });
    } finally {
      await session.close();
      if (videoDir) {
        await rm(videoDir, { recursive: true, force: true });
      }
    }
  }

  /**
   * Stores one result (its screenshot, and the session's video when it failed); idempotent per
   * test × viewport. `videos` knows the recordings already stored in this run (one per session).
   */
  private async persist(
    testRunId: string,
    projectId: string,
    result: UxTestResult,
    position: number,
    videos: Map<Buffer, string>,
  ): Promise<UxResult> {
    const data = {
      position,
      name: result.name,
      status: result.status,
      preconditions: result.preconditions,
      pageUrl: result.pageUrl,
      target: result.target,
      action: result.action,
      expected: result.expected,
      actual: result.actual,
      failureReason: result.failureReason,
      durationMs: result.durationMs,
      details: result.details,
      ...(result.matrix ? { matrix: toJsonValue(result.matrix) } : {}),
    };
    const row = await this.prisma.uxTestResult.upsert({
      where: {
        testRunId_testId_viewport: { testRunId, testId: result.testId, viewport: result.viewport },
      },
      create: { testRunId, projectId, testId: result.testId, viewport: result.viewport, ...data },
      update: data,
      select: { id: true },
    });
    let hasScreenshot = false;
    if (result.screenshot) {
      const key = journeyScreenshotKey({ projectId, testRunId }, row.id);
      await this.storage.put(key, (await toWebp(result.screenshot)).image, 'image/webp');
      await this.prisma.uxTestResult.update({
        where: { id: row.id },
        data: { screenshotKey: key },
      });
      hasScreenshot = true;
    }
    let hasVideo = false;
    if (result.video) {
      let key = videos.get(result.video);
      if (!key) {
        key = journeyVideoKey({ projectId, testRunId }, row.id);
        await this.storage.put(key, result.video, 'video/webm');
        videos.set(result.video, key);
      }
      await this.prisma.uxTestResult.update({ where: { id: row.id }, data: { videoKey: key } });
      hasVideo = true;
    }
    const { matrix: _matrix, position: _position, ...fields } = data;
    return {
      id: row.id,
      testRunId,
      testId: result.testId,
      viewport: result.viewport,
      ...fields,
      hasScreenshot,
      hasVideo,
      // The rules read axe-core's findings from here; issues keep them as evidence (P9-06).
      accessibility: result.accessibility ?? null,
      blocked: result.blocked ?? false,
      absent: result.absent ?? false,
    };
  }
}
