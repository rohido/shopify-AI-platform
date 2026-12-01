import { Injectable, Logger } from '@nestjs/common';
import {
  auditConfigurationSchema,
  type FieldMetrics,
  type PerformancePage,
  type PerformanceStrategy,
  QUEUES,
  resolveAuditConfiguration,
} from '@qa/core';
import { PERFORMANCE_RULES, type PerformanceAuditInput, performanceSample } from '@qa/engine';
import { type Job, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { RuleAuditService } from '../rule-engine/rule-audit.service.js';
import { GooglePerformanceClient, PerformanceQuotaError } from './google-performance.client.js';

/** Lighthouse runs are slow and quota-bound: a couple at a time. */
const CONCURRENCY = 2;
const STRATEGY: PerformanceStrategy = 'MOBILE';

const skipped = (reason: string, message: string): ModuleJobOutcome => ({
  status: 'SKIPPED',
  result: { reason, message },
});

/**
 * Performance (P7-04, part of SEO): one page per key template measured by PageSpeed Insights
 * (mobile lab run) and the Chrome UX Report (real users), judged by the performance rules.
 */
@Injectable()
export class PerformanceAuditHandler implements QueueHandler {
  readonly queue = QUEUES.performanceAudit;
  private readonly logger = new Logger(PerformanceAuditHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ModuleJobRunner,
    private readonly audit: RuleAuditService,
    private readonly google: GooglePerformanceClient,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, ({ testRunId }) => this.evaluate(testRunId));
  }

  private async evaluate(testRunId: string): Promise<ModuleJobOutcome> {
    if (!this.google.configured) {
      return skipped(
        'NO_API_KEY',
        'Add a free Google API key (PAGESPEED_API_KEY, PageSpeed Insights + Chrome UX Report APIs) to measure performance',
      );
    }
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        organizationId: true,
        projectId: true,
        configuration: true,
        project: { select: { websiteUrl: true, storefrontPasswordEncrypted: true } },
      },
    });
    if (!run) {
      throw new UnrecoverableError('Audit not found');
    }
    if (run.project.storefrontPasswordEncrypted) {
      return skipped(
        'PASSWORD_PROTECTED',
        'PageSpeed Insights cannot open password-protected stores',
      );
    }
    const parsed = auditConfigurationSchema.safeParse(run.configuration);
    const configuration = parsed.success ? parsed.data : resolveAuditConfiguration();
    const origin = new URL(run.project.websiteUrl).origin;
    const crawled = await this.prisma.page.findMany({
      where: {
        projectId: run.projectId,
        snapshots: { some: { testRunId } },
        httpStatus: 200,
        contentType: { contains: 'html' },
      },
      select: { url: true, finalUrl: true, pageType: true, depth: true, title: true },
    });
    const sample = performanceSample(
      crawled.map((page) => ({ ...page, url: page.finalUrl ?? page.url })),
    );
    if (sample.length === 0) {
      return skipped('NO_PAGES', 'No home, product, collection or article page was crawled');
    }

    const pages: PerformancePage[] = [];
    let quotaHit = false;
    let next = 0;
    const worker = async () => {
      while (next < sample.length) {
        const target = sample[next];
        next += 1;
        if (target) {
          pages.push(
            await this.measure(target.url, target.pageType, () => {
              quotaHit = true;
            }),
          );
        }
      }
    };
    const [originField] = await Promise.all([
      this.field({ origin }),
      Promise.all(Array.from({ length: Math.min(CONCURRENCY, sample.length) }, worker)),
    ]);
    if (pages.every((page) => page.lab === null) && quotaHit) {
      return skipped(
        'QUOTA',
        'The PageSpeed Insights quota is exhausted; the next audit will measure again',
      );
    }
    // Keep the template order (home, product, collection, article) for the dashboard.
    pages.sort(
      (a, b) =>
        sample.findIndex((item) => item.url === a.url) -
        sample.findIndex((item) => item.url === b.url),
    );
    const input: PerformanceAuditInput = { origin, strategy: STRATEGY, pages, originField };
    return this.audit.execute({
      context: {
        testRunId,
        organizationId: run.organizationId,
        projectId: run.projectId,
        configuration,
      },
      module: 'SEO',
      rules: PERFORMANCE_RULES,
      input,
      // A sample of templates: issues on pages outside it stay open until measured again.
      complete: false,
      facts: () => ({
        kind: 'PERFORMANCE',
        strategy: STRATEGY,
        pages,
        origin: originField,
        fieldDataQueried: true,
      }),
    });
  }

  private async measure(
    url: string,
    pageType: string,
    onQuota: () => void,
  ): Promise<PerformancePage> {
    const [lab, field] = await Promise.all([
      this.google.lab(url, STRATEGY).then(
        (run) => ({ run, error: null }),
        (error: unknown) => {
          if (error instanceof PerformanceQuotaError) {
            onQuota();
          }
          return { run: null, error: error instanceof Error ? error.message : String(error) };
        },
      ),
      this.field({ url }),
    ]);
    return {
      url,
      pageType,
      lab: lab.run?.lab ?? null,
      field,
      opportunities: lab.run?.opportunities ?? [],
      error: lab.run ? null : lab.error,
    };
  }

  /** Real-user data is a bonus: a failure never fails the job. */
  private async field(target: { url: string } | { origin: string }): Promise<FieldMetrics | null> {
    try {
      return await this.google.field(target, STRATEGY);
    } catch (error) {
      this.logger.warn({ err: error }, 'Chrome UX Report query failed');
      return null;
    }
  }
}
