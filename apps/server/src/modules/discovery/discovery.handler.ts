import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  auditConfigurationSchema,
  type CrawlProgress,
  QUEUES,
  resolveAuditConfiguration,
} from '@qa/core';
import {
  assertAnswered,
  CookieJar,
  type CrawlStats,
  type CrawlSummary,
  checkLinks,
  crawlSite,
  createSafeFetcher,
  FetchBlockedError,
  FetchNetworkError,
  isPasswordPage,
  type SafeFetcher,
  StorefrontUnavailableError,
  unlockStorefront,
} from '@qa/crawler';
import { type Job, UnrecoverableError } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { crawlerAccessSelect, storeHeadersFor } from '../../common/crawler/crawler-access.js';
import {
  CRAWLER_NETWORK_OPTIONS,
  type CrawlerNetworkOptions,
} from '../../common/crawler/crawler-network.module.js';
import { SecretBoxService } from '../../common/crypto/secret-box.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { RunLifecycleService } from '../orchestrator/run-lifecycle.service.js';
import { crawlPolicyFor } from './crawl-policy.js';
import { LinkCheckCacheService } from './link-check-cache.service.js';
import { PagePersistenceService } from './page-persistence.service.js';

/** What a merchant should know about a crawl that didn't see everything. */
function whatIsMissing({ stoppedBecause, ...crawl }: CrawlSummary): string | null {
  switch (stoppedBecause) {
    case 'TIME_LIMIT':
      return `The store answered too slowly to read it all in time: this audit covers ${crawl.crawled} of the ${crawl.discovered} pages found`;
    case 'UNANSWERED':
      return `The store was too busy to answer for ${crawl.unanswered} pages: what was found there before stays open`;
    default:
      return null;
  }
}

const PROGRESS_INTERVAL_MS = 1_000;
const MAX_LINK_CHECKS = 1_000;

interface DiscoveryTarget {
  id: string;
  websiteUrl: string;
  verificationStatus: 'UNVERIFIED' | 'VERIFIED';
  storefrontPasswordEncrypted: string | null;
}

/**
 * Discovery stage (PRD §2.1 steps 4–5): unlock password-protected stores, crawl and classify the
 * storefront, persist pages incrementally, then check link targets. Every module reads its output.
 */
@Injectable()
export class DiscoveryHandler implements QueueHandler {
  readonly queue = QUEUES.discovery;
  private readonly logger = new Logger(DiscoveryHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ModuleJobRunner,
    private readonly lifecycle: RunLifecycleService,
    private readonly pages: PagePersistenceService,
    private readonly secrets: SecretBoxService,
    private readonly linkCache: LinkCheckCacheService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CRAWLER_NETWORK_OPTIONS) private readonly network: CrawlerNetworkOptions,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, ({ testRunId, jobType }) => this.discover(testRunId, jobType));
  }

  private async discover(testRunId: string, jobType: string): Promise<ModuleJobOutcome> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        configuration: true,
        project: {
          select: {
            id: true,
            verificationStatus: true,
            storefrontPasswordEncrypted: true,
            ...crawlerAccessSelect,
          },
        },
      },
    });
    if (!run) {
      throw new UnrecoverableError('Audit not found');
    }
    const parsed = auditConfigurationSchema.safeParse(run.configuration);
    const configuration = parsed.success ? parsed.data : resolveAuditConfiguration();
    const policy = crawlPolicyFor(
      run.project.verificationStatus,
      configuration,
      this.config.crawlTime,
    );
    const storeHeaders = storeHeadersFor(run.project, this.secrets);
    const fetcher = createSafeFetcher({
      userAgent: this.config.crawlerUserAgent,
      ...(storeHeaders ? { storeHeaders } : {}),
      ...this.network,
    });
    const cookieJar = new CookieJar();

    try {
      await this.ensureAccess(fetcher, run.project, cookieJar);
      const progress = this.progressReporter(testRunId, jobType);
      const summary = await crawlSite(
        fetcher,
        {
          startUrl: run.project.websiteUrl,
          ...policy,
          userAgent: this.config.crawlerUserAgent,
          cookieJar,
          shouldStop: () => this.lifecycle.isCancelled(testRunId),
        },
        {
          onPage: (page) => this.pages.save(run.project.id, testRunId, page),
          onProgress: (stats) => progress.report(stats),
        },
      );
      await progress.flush();
      if (
        summary.crawled === 0 &&
        summary.robotsBlocked === 0 &&
        summary.stoppedBecause !== 'CANCELLED'
      ) {
        throw new Error(
          `${new URL(run.project.websiteUrl).host} stopped answering before a page could be read. Try again later.`,
        );
      }
      await this.pages.resolveInternalLinkStatuses(run.project.id, testRunId);
      const linksChecked = configuration.includeExternalLinks
        ? await this.checkLinkTargets(fetcher, run.project.id, testRunId)
        : 0;
      const message = whatIsMissing(summary);
      const crawl: CrawlProgress = {
        discovered: summary.discovered,
        crawled: summary.crawled,
        failed: summary.failed,
        robotsBlocked: summary.robotsBlocked,
      };
      return {
        status: 'COMPLETED',
        result: {
          crawl,
          stoppedBecause: summary.stoppedBecause,
          policy,
          robots: summary.robots,
          sitemaps: summary.sitemaps,
          sitemapUrlCount: summary.sitemapUrlCount,
          linksChecked,
          durationMs: summary.durationMs,
          ...(message ? { message } : {}),
        },
      };
    } catch (error) {
      throw this.explain(error, run.project.websiteUrl);
    } finally {
      await fetcher.close();
    }
  }

  /** Fails fast with an actionable message when the storefront is password protected. */
  private async ensureAccess(fetcher: SafeFetcher, project: DiscoveryTarget, jar: CookieJar) {
    const origin = new URL(project.websiteUrl).origin;
    if (project.storefrontPasswordEncrypted) {
      const password = this.secrets.decrypt(project.storefrontPasswordEncrypted);
      const result = await unlockStorefront(fetcher, origin, password, jar);
      if (result === 'INVALID_PASSWORD') {
        throw new UnrecoverableError(
          'The storefront password was rejected. Update it in the project settings.',
        );
      }
      return;
    }
    const home = await fetcher.fetch(`${origin}/`, { cookieJar: jar });
    if (isPasswordPage(home)) {
      throw new UnrecoverableError(
        'This store is password protected. Add the storefront password in the project settings.',
      );
    }
    assertAnswered(home);
  }

  private async checkLinkTargets(fetcher: SafeFetcher, projectId: string, testRunId: string) {
    const targets = await this.pages.uncheckedLinkTargets(projectId, testRunId, MAX_LINK_CHECKS);
    const results = await checkLinks(fetcher, targets, {
      cache: this.linkCache,
      timeLimitMs: this.config.crawlTime.linksMs,
      shouldStop: () => this.lifecycle.isCancelled(testRunId),
    });
    for (const result of results.values()) {
      await this.pages.recordLinkStatus(projectId, result.url, result.status, result.error);
    }
    return results.size;
  }

  /** Writes live crawl counters at most once per second (UI progress via SSE). */
  private progressReporter(testRunId: string, jobType: string) {
    let latest: CrawlStats | null = null;
    let lastWrite = 0;
    let pending: Promise<void> = Promise.resolve();
    const write = (stats: CrawlStats) => {
      lastWrite = Date.now();
      pending = pending
        .then(() => this.lifecycle.updateJobResult(testRunId, jobType, { crawl: stats }))
        .catch((error: unknown) => this.logger.warn({ err: error }, 'Progress update failed'));
    };
    return {
      report: (stats: CrawlStats) => {
        latest = stats;
        if (Date.now() - lastWrite >= PROGRESS_INTERVAL_MS) {
          write(stats);
        }
      },
      flush: async () => {
        if (latest) {
          write(latest);
        }
        await pending;
      },
    };
  }

  /** Turns low-level failures into messages a store owner can act on. */
  private explain(error: unknown, websiteUrl: string): unknown {
    if (error instanceof UnrecoverableError) {
      return error;
    }
    const host = new URL(websiteUrl).host;
    if (error instanceof FetchBlockedError) {
      return new UnrecoverableError(
        `${host} resolves to a private network address and cannot be audited.`,
      );
    }
    if (error instanceof FetchNetworkError) {
      return new Error(
        `Could not reach ${host} (${error.code}). Check the store URL and try again.`,
      );
    }
    if (error instanceof StorefrontUnavailableError) {
      const message = `${host} answers with an error (HTTP ${error.status}) instead of its home page.`;
      // The queue tries again after what usually passes.
      return error.passing
        ? new Error(`${message} It is busy or broken: try again later.`)
        : new UnrecoverableError(`${message} Open it in a private window: audits see the same.`);
    }
    return error;
  }
}
