import { Injectable } from '@nestjs/common';
import { QUEUES } from '@qa/core';
import { SEO_RULES, seoFacts } from '@qa/engine';
import type { Job } from 'bullmq';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { CrawlInputLoader } from './crawl-input.loader.js';
import { RuleAuditService } from './rule-audit.service.js';

/** SEO Basic (PRD §5): deterministic checks on the crawled HTML, robots.txt and sitemaps. */
@Injectable()
export class SeoAuditHandler implements QueueHandler {
  readonly queue = QUEUES.seoAudit;

  constructor(
    private readonly runner: ModuleJobRunner,
    private readonly loader: CrawlInputLoader,
    private readonly audit: RuleAuditService,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, async ({ testRunId }) => {
      const context = await this.loader.load(testRunId);
      return this.audit.execute({
        context,
        module: 'SEO',
        rules: SEO_RULES,
        input: context.input,
        complete: context.input.crawlComplete,
        facts: () => seoFacts(context.input, context.discovery.sitemapUrlCount),
      });
    });
  }
}
