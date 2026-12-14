import { Injectable, Logger } from '@nestjs/common';
import {
  auditConfigurationSchema,
  DISCOVERY_JOB_TYPE,
  discoveryResultSchema,
  QUEUES,
  resolveAuditConfiguration,
  SHOPIFY_SYNC_JOB_TYPE,
} from '@qa/core';
import { STOREFRONT_RULES, storefrontFacts } from '@qa/engine';
import { type Job, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { LinkSuggestionService } from '../ai/link-suggestion.service.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { RuleAuditService } from './rule-audit.service.js';
import { StorefrontInputLoader } from './storefront-input.loader.js';

const skipped = (reason: string, message: string): ModuleJobOutcome => ({
  status: 'SKIPPED',
  result: { reason, message },
});

/**
 * Storefront ↔ store admin reconciliation (P8-01, the `content-linking` job of Content): this
 * audit's crawl against this audit's store sync, so neither side is ever stale. Without a crawl
 * only the navigation menus can be judged against the admin records.
 */
@Injectable()
export class StorefrontAuditHandler implements QueueHandler {
  readonly queue = QUEUES.contentLinking;
  private readonly logger = new Logger(StorefrontAuditHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ModuleJobRunner,
    private readonly loader: StorefrontInputLoader,
    private readonly audit: RuleAuditService,
    private readonly links: LinkSuggestionService,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, ({ testRunId }) => this.evaluate(testRunId));
  }

  private async evaluate(testRunId: string): Promise<ModuleJobOutcome> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        organizationId: true,
        projectId: true,
        configuration: true,
        project: { select: { websiteUrl: true } },
        jobs: {
          where: { jobType: { in: [DISCOVERY_JOB_TYPE, SHOPIFY_SYNC_JOB_TYPE] } },
          select: { jobType: true, status: true, errorMessage: true, result: true },
        },
      },
    });
    if (!run) {
      throw new UnrecoverableError('Audit not found');
    }
    const parsed = auditConfigurationSchema.safeParse(run.configuration);
    const configuration = parsed.success ? parsed.data : resolveAuditConfiguration();
    if (!configuration.enableShopifyDataAudit) {
      return skipped('DISABLED', 'Store data checks are turned off for this audit');
    }
    const sync = run.jobs.find((job) => job.jobType === SHOPIFY_SYNC_JOB_TYPE);
    const discovery = run.jobs.find((job) => job.jobType === DISCOVERY_JOB_TYPE);
    if (!sync) {
      return skipped(
        'NOT_CONNECTED',
        'Connect the Shopify store to compare the storefront with the store admin',
      );
    }
    if (sync.status !== 'COMPLETED') {
      return skipped(
        'STORE_SYNC_FAILED',
        `The store data sync for this audit did not complete${sync.errorMessage ? `: ${sync.errorMessage}` : ''}`,
      );
    }
    const crawled = discovery?.status === 'COMPLETED';
    const crawl = discoveryResultSchema.safeParse(discovery?.result);
    const input = await this.loader.load({
      testRunId,
      projectId: run.projectId,
      origin: new URL(run.project.websiteUrl).origin,
      crawled,
      crawlComplete: crawled && crawl.success && crawl.data.stoppedBecause === 'COMPLETED',
      now: new Date(),
    });
    if (!input) {
      return skipped(
        'NOT_CONNECTED',
        'Connect the Shopify store to compare the storefront with the store admin',
      );
    }
    const outcome = await this.audit.execute({
      context: {
        testRunId,
        organizationId: run.organizationId,
        projectId: run.projectId,
        configuration,
      },
      module: 'CONTENT',
      rules: STOREFRONT_RULES,
      input,
      // Each rule says which records and menu items it judged; nothing else is concluded.
      complete: false,
      facts: () => storefrontFacts(input),
    });
    if (configuration.enableAiAnalysis && this.links.enabled) {
      // Suggestions are extra (P12-03): they never fail the check that found the gaps.
      await this.links
        .suggest(
          input,
          { organizationId: run.organizationId, projectId: run.projectId, testRunId },
          configuration.rules,
        )
        .catch((error: unknown) =>
          this.logger.warn({ testRunId, error }, 'Linking suggestions failed'),
        );
    }
    return outcome;
  }
}
