import { Injectable } from '@nestjs/common';
import { QUEUES, scanLevelAllows } from '@qa/core';
import type { StoreHeaders } from '@qa/crawler';
import { documents, firstPartyScripts, SECURITY_RULES, securityFacts } from '@qa/engine';
import { isShopifyPlatformScript } from '@qa/shopify';
import type { Job } from 'bullmq';
import { crawlerAccessSelect, storeHeadersFor } from '../../common/crawler/crawler-access.js';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { CrawlInputLoader } from './crawl-input.loader.js';
import { RuleAuditService } from './rule-audit.service.js';
import { ScriptScannerService } from './script-scanner.service.js';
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
    private readonly scripts: ScriptScannerService,
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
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
      const level = context.configuration.securityScanLevel;
      const [transport, pageSecrets, scriptScan] = await Promise.all([
        this.transport.probe(context.input.origin),
        this.scanner.scan(scanned),
        // The site's own scripts are extra requests: STANDARD and up only (D-057).
        scanLevelAllows(level, 'STANDARD')
          ? this.scripts.scan(
              firstPartyScripts(
                context.input,
                context.input.platformHosted === 'SHOPIFY' ? isShopifyPlatformScript : () => false,
              ),
              await this.storeHeaders(context.projectId),
            )
          : null,
      ]);
      const input = {
        ...context.input,
        transport,
        secrets: [...pageSecrets, ...(scriptScan?.secrets ?? [])],
        scripts: scriptScan?.scripts ?? null,
      };
      return this.audit.execute({
        context,
        module: 'SECURITY',
        rules: SECURITY_RULES,
        input,
        complete: input.crawlComplete,
        facts: (result) => securityFacts(input, result, level),
      });
    });
  }

  /** The merchant's crawler access signature, for requests to the store itself (D-055). */
  private async storeHeaders(projectId: string): Promise<StoreHeaders | undefined> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: crawlerAccessSelect,
    });
    return project ? storeHeadersFor(project, this.secrets) : undefined;
  }
}
