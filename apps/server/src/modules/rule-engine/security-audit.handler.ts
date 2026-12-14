import { Injectable } from '@nestjs/common';
import { QUEUES } from '@qa/core';
import { documents, SECURITY_RULES, securityFacts } from '@qa/engine';
import type { Job } from 'bullmq';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { CrawlInputLoader } from './crawl-input.loader.js';
import { RuleAuditService } from './rule-audit.service.js';
import { SecretScannerService } from './secret-scanner.service.js';
import { TransportProbeService } from './transport-probe.service.js';

/**
 * Security (PRD §7) at the audit's scan level (D-057). The passive checks every level runs see only
 * what any visitor's browser sees — TLS, the HTTP redirect, response headers, cookies, loaded
 * resources and page source; checks needing a higher level run only when the audit has it.
 */
@Injectable()
export class SecurityAuditHandler implements QueueHandler {
  readonly queue = QUEUES.securityAudit;

  constructor(
    private readonly runner: ModuleJobRunner,
    private readonly loader: CrawlInputLoader,
    private readonly audit: RuleAuditService,
    private readonly transport: TransportProbeService,
    private readonly scanner: SecretScannerService,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, async ({ testRunId }) => {
      const context = await this.loader.load(testRunId);
      if (!context.configuration.enableSecurityAudit) {
        return {
          status: 'SKIPPED',
          result: { reason: 'DISABLED', message: 'Security checks are turned off for this audit' },
        };
      }
      const scanned = documents(context.input).flatMap((page) => {
        const htmlKey = context.htmlKeys.get(page.url);
        return htmlKey ? [{ url: page.finalUrl ?? page.url, htmlKey }] : [];
      });
      const [transport, secrets] = await Promise.all([
        this.transport.probe(context.input.origin),
        this.scanner.scan(scanned),
      ]);
      const input = { ...context.input, transport, secrets };
      return this.audit.execute({
        context,
        module: 'SECURITY',
        rules: SECURITY_RULES,
        input,
        complete: input.crawlComplete,
        facts: (result) => securityFacts(input, result, context.configuration.securityScanLevel),
      });
    });
  }
}
