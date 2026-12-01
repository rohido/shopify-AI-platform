import { Injectable } from '@nestjs/common';
import { QUEUES } from '@qa/core';
import { SEO_RULES, seoFacts } from '@qa/engine';
import type { Job } from 'bullmq';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { CrawlInputLoader } from './crawl-input.loader.js';
import { PlatformDomainProbe } from './platform-domain.probe.js';
import { RuleAuditService } from './rule-audit.service.js';
import { StoreOfferLoader } from './store-offer.loader.js';

/**
 * SEO (PRD §5): deterministic checks on the crawled HTML, robots.txt, sitemaps, structured data
 * (cross-checked against the synced catalogue), Shopify URL patterns, hreflang and the platform
 * domain redirect.
 */
@Injectable()
export class SeoAuditHandler implements QueueHandler {
  readonly queue = QUEUES.seoAudit;

  constructor(
    private readonly runner: ModuleJobRunner,
    private readonly loader: CrawlInputLoader,
    private readonly audit: RuleAuditService,
    private readonly offers: StoreOfferLoader,
    private readonly platformDomain: PlatformDomainProbe,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, async ({ testRunId }) => {
      const context = await this.loader.load(testRunId);
      // Product structured data is cross-checked with the catalogue this audit synced (P7-01);
      // the platform domain must redirect to the store (P7-02).
      const [store, platformDomain] = await Promise.all([
        this.offers.load(testRunId, context.projectId),
        this.platformDomain.probe(context.projectId, context.input.siteHosts),
      ]);
      const input = { ...context.input, store, platformDomain };
      return this.audit.execute({
        context,
        module: 'SEO',
        rules: SEO_RULES,
        input,
        complete: input.crawlComplete,
        facts: (result) => seoFacts(input, context.discovery.sitemapUrlCount, result),
      });
    });
  }
}
