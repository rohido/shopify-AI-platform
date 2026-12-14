import { Injectable } from '@nestjs/common';
import { QUEUES, scanLevelAllows } from '@qa/core';
import type { StoreHeaders } from '@qa/crawler';
import {
  documents,
  firstPartyScripts,
  loginPageCandidates,
  SECURITY_RULES,
  securityFacts,
  thirdPartyDomains,
} from '@qa/engine';
import { isShopifyPlatformScript } from '@qa/shopify';
import type { Job } from 'bullmq';
import { crawlerAccessSelect, storeHeadersFor } from '../../common/crawler/crawler-access.js';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { CrawlInputLoader } from './crawl-input.loader.js';
import { DomainBlocklistService } from './domain-blocklist.service.js';
import { FileProbeService } from './file-probe.service.js';
import { LoginProbeService } from './login-probe.service.js';
import { RuleAuditService } from './rule-audit.service.js';
import { ScriptScannerService } from './script-scanner.service.js';
import { SecretScannerService } from './secret-scanner.service.js';
import { ThirdPartyInventoryService } from './third-party-inventory.service.js';
import { ThirdPartySizeService } from './third-party-size.service.js';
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
    private readonly files: FileProbeService,
    private readonly logins: LoginProbeService,
    private readonly inventory: ThirdPartyInventoryService,
    private readonly blocklist: DomainBlocklistService,
    private readonly sizes: ThirdPartySizeService,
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
      // Scripts, file and login probes are extra requests: STANDARD and up only (D-057).
      const standard = scanLevelAllows(level, 'STANDARD');
      const { origin, platformHosted, siteHosts } = context.input;
      // A platform-hosted storefront serves every path and its login pages itself.
      const selfHosted = standard && platformHosted === null;
      const headers = standard ? await this.storeHeaders(context.projectId) : undefined;
      // Third-party risk works on what pages load anyway: every level (D-060).
      const domains = thirdPartyDomains(context.input);
      const strangerScripts = [
        ...new Set(
          domains
            .filter((domain) => domain.owner === 'THIRD_PARTY')
            .flatMap((domain) => domain.scriptUrls),
        ),
      ];
      const [transport, pageSecrets, scriptScan, files, login, known, blocklist, scriptBytes] =
        await Promise.all([
          this.transport.probe(origin),
          this.scanner.scan(scanned),
          standard
            ? this.scripts.scan(
                firstPartyScripts(
                  context.input,
                  platformHosted === 'SHOPIFY' ? isShopifyPlatformScript : () => false,
                ),
                headers,
              )
            : null,
          selfHosted ? this.files.probe(origin, headers) : null,
          selfHosted
            ? this.logins.probe(loginPageCandidates(context.input), siteHosts, headers)
            : null,
          this.inventory.known(context.projectId, testRunId),
          this.blocklist.current(),
          this.sizes.sizes(strangerScripts),
        ]);
      const input = {
        ...context.input,
        transport,
        secrets: [...pageSecrets, ...(scriptScan?.secrets ?? [])],
        scripts: scriptScan?.scripts ?? null,
        files,
        login,
        thirdParty: {
          known,
          blocklist: blocklist.hosts,
          blocklistMissing: blocklist.missing,
          scriptBytes,
        },
      };
      const outcome = await this.audit.execute({
        context,
        module: 'SECURITY',
        rules: SECURITY_RULES,
        input,
        complete: input.crawlComplete,
        facts: (result) => securityFacts(input, result, level),
      });
      // Only once judged: a retried job still sees this audit's new domains as new.
      await this.inventory.record(
        context.organizationId,
        context.projectId,
        testRunId,
        domains.map((domain) => domain.host),
      );
      return outcome;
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
