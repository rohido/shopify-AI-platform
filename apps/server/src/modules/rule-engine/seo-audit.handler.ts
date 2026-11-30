import { Injectable } from '@nestjs/common';
import { QUEUES } from '@qa/core';
import { SEO_RULES, seoFacts } from '@qa/engine';
import type { Job } from 'bullmq';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { CrawlInputLoader } from './crawl-input.loader.js';
import { RuleAuditService } from './rule-audit.service.js';
import { StoreOfferLoader } from './store-offer.loader.js';

/**
 * SEO (PRD §5): deterministic checks on the crawled HTML, robots.txt, sitemaps and structured
 * data, with product markup cross-checked against the synced store catalogue.
 */
@Injectable()
export class SeoAuditHandler implements QueueHandler {
  readonly queue = QUEUES.seoAudit;

  constructor(
    private readonly runner: ModuleJobRunner,
    private readonly loader: CrawlInputLoader,
    private readonly audit: RuleAuditService,
    private readonly offers: StoreOfferLoader,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, async ({ testRunId }) => {
      const context = await this.loader.load(testRunId);
      // Product structured data is cross-checked with the catalogue this audit synced (P7-01).
      const input = {
        ...context.input,
        store: await this.offers.load(testRunId, context.projectId),
      };
      return this.audit.execute({
        context,
        module: 'SEO',
        rules: SEO_RULES,
        input,
        complete: input.crawlComplete,
        facts: () => seoFacts(input, context.discovery.sitemapUrlCount),
      });
    });
  }
}
