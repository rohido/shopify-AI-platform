import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AiImage } from '@qa/ai';
import { cropImage } from '@qa/browser';
import { type RuleOverrides, type VisualReview, visualRegionSchema } from '@qa/core';
import {
  pathOf,
  REVIEW_REGIONS,
  type ReviewRegion,
  type UiCapture,
  type VisualReviewSubject,
  verifiedVisualReview,
  visualChangeTolerance,
  visualReviewRequest,
} from '@qa/engine';
import { z } from 'zod';
import { inParallel } from '../../common/concurrency/in-parallel.js';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { toJsonValue } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import type { AiScope } from './ai-budget.service.js';
import { AiGatewayService } from './ai-gateway.service.js';

/** Page around a region the model sees too, for context (CSS px). */
const CONTEXT = 24;
/** Tallest part of a region shown (CSS px): its top, where a change starts. */
const MAX_CROP_HEIGHT = 900;
/** Longest side of an image sent (px): some 580 tokens at Qwen's 32-px patches. */
const MAX_IMAGE_SIDE = 768;

const regionsSchema = z.array(visualRegionSchema);

type ReviewScope = AiScope & { projectId: string; testRunId: string };

/** The region with some page around it, inside the page and at most `MAX_CROP_HEIGHT` tall. */
const cropBox = (region: ReviewRegion, pageWidth: number): ReviewRegion => {
  const x = Math.max(0, region.x - CONTEXT);
  const y = Math.max(0, region.y - CONTEXT);
  return {
    x,
    y,
    width: Math.min(pageWidth, region.x + region.width + CONTEXT) - x,
    height: Math.min(region.height + 2 * CONTEXT, MAX_CROP_HEIGHT),
  };
};

/**
 * Visual diff interpretation (P12-03, D-070): for screenshots that changed beyond the visual-change
 * rule's tolerance, the largest changed regions are cropped from the baseline and the new
 * screenshot and read by the AI. The reading is stored on the capture and goes along with the
 * finding as advisory evidence; it never changes what the pixels decided.
 */
@Injectable()
export class VisualReviewService {
  private readonly logger = new Logger(VisualReviewService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly gateway: AiGatewayService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  get enabled(): boolean {
    return this.config.ai.apiKey !== null;
  }

  /**
   * Reads the captures the visual-change rule flags under the audit's rule overrides, most changed
   * first and at most `AI_VISUAL_MAX_CAPTURES`; returns the readings by capture id.
   */
  async review(
    captures: readonly UiCapture[],
    scope: ReviewScope,
    rules: RuleOverrides = {},
  ): Promise<Map<string, VisualReview>> {
    const reviews = new Map<string, VisualReview>();
    const tolerance = visualChangeTolerance(rules);
    if (tolerance === null) {
      return reviews;
    }
    const changed = captures
      .filter((capture) => (capture.visual?.changedRatio ?? 0) * 100 > tolerance)
      .sort((a, b) => (b.visual?.changedRatio ?? 0) - (a.visual?.changedRatio ?? 0))
      .slice(0, this.config.ai.visualMaxCaptures);
    await inParallel(changed, this.config.ai.concurrency, async (capture) => {
      const review = await this.reviewOne(capture, scope);
      if (review) {
        reviews.set(capture.id, review);
      }
    });
    return reviews;
  }

  private async reviewOne(capture: UiCapture, scope: ReviewScope): Promise<VisualReview | null> {
    const shot = { screenshotKey: true, imageWidth: true, fullHeight: true } as const;
    const row = await this.prisma.uiCapture.findFirst({
      where: { id: capture.id, testRunId: scope.testRunId, projectId: scope.projectId },
      select: { ...shot, visualRegions: true, baselineCaptureId: true },
    });
    const baseline = row?.baselineCaptureId
      ? await this.prisma.uiCapture.findFirst({
          where: { id: row.baselineCaptureId, projectId: scope.projectId },
          select: shot,
        })
      : null;
    const regions = regionsSchema.safeParse(row?.visualRegions ?? []);
    if (
      !capture.visual ||
      !row?.screenshotKey ||
      !row.imageWidth ||
      !baseline?.screenshotKey ||
      !baseline.imageWidth ||
      !regions.success ||
      regions.data.length === 0
    ) {
      return null;
    }
    const [before, after] = await Promise.all([
      this.storage.get(baseline.screenshotKey),
      this.storage.get(row.screenshotKey),
    ]);
    if (!before || !after) {
      return null;
    }
    const subject: VisualReviewSubject = {
      path: pathOf(capture.pageUrl),
      viewport: capture.viewport,
      changedRatio: capture.visual.changedRatio,
      heightChange: (row.fullHeight ?? 0) - (baseline.fullHeight ?? 0),
      regions: regions.data.slice(0, REVIEW_REGIONS),
    };
    const pageWidth = Math.min(row.imageWidth, baseline.imageWidth);
    const images: AiImage[] = [];
    for (const region of subject.regions) {
      const box = cropBox(region, pageWidth);
      for (const [image, cssWidth] of [
        [before, baseline.imageWidth],
        [after, row.imageWidth],
      ] as const) {
        const crop = await cropImage(image, box, { maxSide: MAX_IMAGE_SIDE, cssWidth });
        images.push({ ...crop, mimeType: 'image/jpeg' });
      }
    }
    // Storefront pages as any visitor sees them: public data.
    const outcome = await this.gateway.run('VISUAL_DIFF', scope, {
      ...visualReviewRequest(subject),
      images,
      dataClass: 'PUBLIC',
    });
    if (outcome.status !== 'DONE') {
      this.logger.warn(
        {
          testRunId: scope.testRunId,
          captureId: capture.id,
          status: outcome.status,
          why: outcome.message,
        },
        'No AI reading of the visual change',
      );
      return null;
    }
    const review = verifiedVisualReview(subject, outcome.data, {
      model: outcome.model,
      reviewedAt: new Date().toISOString(),
    });
    if (review) {
      await this.prisma.uiCapture.update({
        where: { id: capture.id },
        data: { visualReview: toJsonValue(review) },
      });
    }
    return review;
  }
}
