import { Injectable } from '@nestjs/common';
import {
  type AuditConfiguration,
  auditConfigurationSchema,
  type ModuleFacts,
  QUEUES,
  type QueueName,
  resolveAuditConfiguration,
  SHOPIFY_SYNC_JOB_TYPE,
} from '@qa/core';
import {
  blogFacts,
  CONTENT_RULES_BY_JOB,
  type ContentJobType,
  collectionFacts,
  contentAiFacts,
  imagesToAnalyse,
  inventoryFacts,
  mediaFacts,
  productFacts,
  type RuleRunResult,
  type StoreAuditInput,
  storeImages,
} from '@qa/engine';
import { type Job, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { ContentReviewService } from '../ai/content-review.service.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { ImageProbeService, MAX_ANALYSED_IMAGES } from './image-probe.service.js';
import { RuleAuditService } from './rule-audit.service.js';
import { StoreInputLoader } from './store-input.loader.js';

/** Queue of each Content & Store Data sub-module (MODULE_JOBS.CONTENT). */
export const CONTENT_JOB_QUEUES: Record<ContentJobType, QueueName> = {
  'product-audit': QUEUES.productAudit,
  'inventory-audit': QUEUES.inventoryAudit,
  'collection-audit': QUEUES.collectionAudit,
  'blog-audit': QUEUES.blogAudit,
  'media-audit': QUEUES.mediaAudit,
  'ai-content': QUEUES.aiAnalysis,
};

const FACTS: Record<
  ContentJobType,
  (input: StoreAuditInput, result: RuleRunResult) => ModuleFacts
> = {
  'product-audit': (input) => productFacts(input),
  'inventory-audit': (input) => inventoryFacts(input),
  'collection-audit': (input) => collectionFacts(input),
  'blog-audit': (input) => blogFacts(input),
  'media-audit': mediaFacts,
  'ai-content': (input) => contentAiFacts(input),
};

/**
 * Content & Store Data (PRD §6): each sub-module job evaluates its rule pack on the synced store
 * snapshot. Runs after the audit's store sync; skipped (never failed) when no store is connected
 * or the project turned the checks off.
 */
@Injectable()
export class ContentAuditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ModuleJobRunner,
    private readonly loader: StoreInputLoader,
    private readonly audit: RuleAuditService,
    private readonly images: ImageProbeService,
    private readonly reviews: ContentReviewService,
  ) {}

  handle(job: Job, jobType: ContentJobType): Promise<void> {
    return this.runner.run(job, ({ testRunId }) => this.evaluate(testRunId, jobType));
  }

  private async evaluate(testRunId: string, jobType: ContentJobType): Promise<ModuleJobOutcome> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        organizationId: true,
        projectId: true,
        configuration: true,
        jobs: {
          where: { jobType: SHOPIFY_SYNC_JOB_TYPE },
          select: { status: true, errorMessage: true },
        },
      },
    });
    if (!run) {
      throw new UnrecoverableError('Audit not found');
    }
    const sync = run.jobs[0];
    const parsed = auditConfigurationSchema.safeParse(run.configuration);
    const configuration: AuditConfiguration = parsed.success
      ? parsed.data
      : resolveAuditConfiguration();
    const disabled = !configuration.enableShopifyDataAudit
      ? 'Store data checks are turned off for this audit'
      : jobType === 'inventory-audit' && !configuration.enableInventoryAudit
        ? 'Inventory checks are turned off for this audit'
        : jobType === 'ai-content' && !configuration.enableAiAnalysis
          ? 'AI analysis is turned off for this audit'
          : null;
    if (disabled) {
      return { status: 'SKIPPED', result: { reason: 'DISABLED', message: disabled } };
    }
    if (sync && sync.status !== 'COMPLETED') {
      // Never judge the store on stale data: this audit's sync didn't refresh it.
      return {
        status: 'SKIPPED',
        result: {
          reason: 'STORE_SYNC_FAILED',
          message: `The store data sync for this audit did not complete${sync.errorMessage ? `: ${sync.errorMessage}` : ''}`,
        },
      };
    }
    const loaded = sync ? await this.loader.load(run.projectId, jobType, new Date()) : null;
    if (!loaded) {
      return {
        status: 'SKIPPED',
        result: {
          reason: 'NOT_CONNECTED',
          message: 'Connect the Shopify store to audit products, inventory and content',
        },
      };
    }
    if (jobType === 'ai-content' && !this.reviews.enabled) {
      // AI is optional (P12-04): without a provider the audit is complete without it.
      return {
        status: 'SKIPPED',
        result: { reason: 'AI_UNAVAILABLE', message: 'No AI provider is configured' },
      };
    }
    const context = {
      testRunId,
      organizationId: run.organizationId,
      projectId: run.projectId,
      configuration,
    };
    const input = await this.completed(jobType, loaded, context);
    return this.audit.execute({
      context,
      module: 'CONTENT',
      rules: CONTENT_RULES_BY_JOB[jobType],
      input,
      // A full store snapshot: an issue whose record is gone (deleted product) is resolved.
      complete: true,
      facts: (result) => FACTS[jobType](input, result),
    });
  }

  /** What some sub-modules need besides the snapshot of the store. */
  private async completed(
    jobType: ContentJobType,
    loaded: StoreAuditInput,
    scope: { testRunId: string; organizationId: string; projectId: string },
  ): Promise<StoreAuditInput> {
    const { testRunId, organizationId, projectId } = scope;
    switch (jobType) {
      case 'media-audit':
        return this.withImages(loaded);
      case 'inventory-audit':
        return {
          ...loaded,
          shownOffers: await this.loader.shownOffers(testRunId, loaded.products),
        };
      case 'ai-content':
        return {
          ...loaded,
          contentReviews: await this.reviews.review(loaded, {
            organizationId,
            projectId,
            testRunId,
          }),
        };
      default:
        return loaded;
    }
  }

  /** The media audit also measures images: original file sizes and downloaded copies (P8-04). */
  private async withImages(loaded: StoreAuditInput): Promise<StoreAuditInput> {
    const [imageBytes, imageSignals] = await Promise.all([
      this.images.measure(storeImages(loaded).flatMap((image) => (image.url ? [image.url] : []))),
      this.images.analyse(imagesToAnalyse(loaded, MAX_ANALYSED_IMAGES)),
    ]);
    return { ...loaded, imageBytes, imageSignals };
  }
}

/** Queue handler of one content sub-module; the work lives in ContentAuditService. */
export class ContentAuditHandler implements QueueHandler {
  readonly queue: QueueName;

  constructor(
    private readonly jobType: ContentJobType,
    private readonly service: ContentAuditService,
  ) {
    this.queue = CONTENT_JOB_QUEUES[jobType];
  }

  handle(job: Job): Promise<void> {
    return this.service.handle(job, this.jobType);
  }
}

/** DI token of the content sub-module handlers (one per queue). */
export const CONTENT_AUDIT_HANDLERS = Symbol('CONTENT_AUDIT_HANDLERS');
