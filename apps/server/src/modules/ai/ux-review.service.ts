import { Inject, Injectable } from '@nestjs/common';
import { cropImage } from '@qa/browser';
import {
  screensToReview,
  type UiCapture,
  type UxReviews,
  uxReviewRequest,
  verifiedUxRemarks,
} from '@qa/engine';
import { inParallel } from '../../common/concurrency/in-parallel.js';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { ARTIFACT_STORAGE, type ArtifactStorage } from '../../common/storage/artifact-storage.js';
import type { AiScope } from './ai-budget.service.js';
import { AiGatewayService } from './ai-gateway.service.js';

/** Longest side of the image sent (px): text stays legible, about 1,000 tokens at 32-px patches. */
const MAX_IMAGE_SIDE = 1280;

/**
 * The AI UX review of one audit (P12-03, D-071), for projects that opted in: the first screen of
 * one page per template goes through the AI gateway, which answers unchanged screens from its
 * cache. What couldn't be read is counted by reason, so its earlier findings stay as they are.
 */
@Injectable()
export class UxReviewService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly gateway: AiGatewayService,
    @Inject(ARTIFACT_STORAGE) private readonly storage: ArtifactStorage,
  ) {}

  get enabled(): boolean {
    return this.config.ai.apiKey !== null;
  }

  async review(
    captures: readonly UiCapture[],
    scope: AiScope & { projectId: string; testRunId: string },
  ): Promise<UxReviews> {
    const reviews: UxReviews['reviews'] = [];
    const unreviewed = new Map<string, number>();
    const skip = (reason: string) => unreviewed.set(reason, (unreviewed.get(reason) ?? 0) + 1);
    const screens = screensToReview(captures, this.config.ai.uxMaxScreens);
    await inParallel(screens, this.config.ai.concurrency, async (capture) => {
      const image = await this.firstScreen(capture, scope);
      if (!image) {
        skip('NO_SCREENSHOT');
        return;
      }
      // Storefront pages as any visitor sees them: public data.
      const outcome = await this.gateway.run('UX_REVIEW', scope, {
        ...uxReviewRequest(capture),
        images: [{ ...image, mimeType: 'image/jpeg' }],
        dataClass: 'PUBLIC',
      });
      if (outcome.status === 'DONE') {
        reviews.push({
          captureId: capture.id,
          remarks: verifiedUxRemarks(outcome.data),
          model: outcome.model,
          cached: outcome.cached,
        });
        return;
      }
      skip(outcome.status === 'SKIPPED' ? outcome.reason : 'FAILED');
    });
    return {
      reviews,
      unreviewed: [...unreviewed].map(([reason, count]) => ({ reason, count })),
    };
  }

  /** What shoppers see before they scroll, cut from the stored screenshot. */
  private async firstScreen(
    capture: UiCapture,
    scope: { projectId: string; testRunId: string },
  ): Promise<Awaited<ReturnType<typeof cropImage>> | null> {
    const row = await this.prisma.uiCapture.findFirst({
      where: { id: capture.id, testRunId: scope.testRunId, projectId: scope.projectId },
      select: { screenshotKey: true, imageWidth: true },
    });
    const image = row?.screenshotKey ? await this.storage.get(row.screenshotKey) : null;
    if (!row?.imageWidth || !image) {
      return null;
    }
    const box = { x: 0, y: 0, width: row.imageWidth, height: capture.viewport.height };
    return cropImage(image, box, { maxSide: MAX_IMAGE_SIDE, cssWidth: row.imageWidth });
  }
}
