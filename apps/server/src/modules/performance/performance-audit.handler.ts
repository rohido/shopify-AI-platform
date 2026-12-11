import { Injectable, Logger } from '@nestjs/common';
import {
  type FieldMetrics,
  type PerformancePage,
  type PerformanceSource,
  type PerformanceStrategy,
  QUEUES,
} from '@qa/core';
import {
  type CrawledPage,
  PERFORMANCE_RULES,
  type PerformanceAuditInput,
  performanceSample,
} from '@qa/engine';
import type { Job } from 'bullmq';
import type { QueueHandler } from '../../worker/queue-handler.js';
import {
  type StorefrontSession,
  StorefrontSessionService,
} from '../browser-audit/storefront-session.service.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { RuleAuditService } from '../rule-engine/rule-audit.service.js';
import { GooglePerformanceClient, PerformanceQuotaError } from './google-performance.client.js';
import type { LabRun } from './lighthouse-result.js';
import { LocalLighthouseService } from './local-lighthouse.service.js';

/** PageSpeed Insights runs are slow and quota-bound: a couple at a time. */
const PAGESPEED_CONCURRENCY = 2;
const STRATEGY: PerformanceStrategy = 'MOBILE';

const skipped = (reason: string, message: string): ModuleJobOutcome => ({
  status: 'SKIPPED',
  result: { reason, message },
});

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface Measurements {
  pages: PerformancePage[];
  originField: FieldMetrics | null;
  quotaHit: boolean;
}

/**
 * Performance (P7-04, part of SEO): one page per key template, measured by PageSpeed Insights
 * (mobile lab run) and the Chrome UX Report (real users) — or, when PageSpeed Insights can't reach
 * the store or has no key, by Lighthouse on this worker (P7-06, lab only) — then judged by the
 * performance rules.
 */
@Injectable()
export class PerformanceAuditHandler implements QueueHandler {
  readonly queue = QUEUES.performanceAudit;
  private readonly logger = new Logger(PerformanceAuditHandler.name);

  constructor(
    private readonly runner: ModuleJobRunner,
    private readonly audit: RuleAuditService,
    private readonly storefront: StorefrontSessionService,
    private readonly google: GooglePerformanceClient,
    private readonly local: LocalLighthouseService,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, ({ testRunId, jobType }) => this.evaluate(testRunId, jobType));
  }

  private async evaluate(testRunId: string, jobType: string): Promise<ModuleJobOutcome> {
    const session = await this.storefront.open(testRunId, jobType);
    try {
      return await this.evaluateWith(session);
    } finally {
      await session.close();
    }
  }

  private async evaluateWith(session: StorefrontSession): Promise<ModuleJobOutcome> {
    const source = this.sourceFor(session);
    if (source === null) {
      return session.passwordProtected
        ? skipped(
            'PASSWORD_PROTECTED',
            'PageSpeed Insights cannot open password-protected stores and local Lighthouse runs are turned off (LOCAL_LIGHTHOUSE)',
          )
        : skipped(
            'NO_API_KEY',
            'Add a free Google API key (PAGESPEED_API_KEY, PageSpeed Insights + Chrome UX Report APIs) or turn on local Lighthouse runs (LOCAL_LIGHTHOUSE) to measure performance',
          );
    }
    const sample = performanceSample(session.crawled);
    if (sample.length === 0) {
      return skipped('NO_PAGES', 'No home, product, collection or article page was crawled');
    }
    const measured =
      source === 'PAGESPEED'
        ? await this.withPagespeed(sample, session.origin)
        : await this.withLocalLighthouse(sample, session);
    if (measured.quotaHit && measured.pages.every((page) => page.lab === null)) {
      return skipped(
        'QUOTA',
        'The PageSpeed Insights quota is exhausted; the next audit will measure again',
      );
    }
    // Keep the template order (home, product, collection, article) for the dashboard.
    const pages = [...measured.pages].sort(
      (a, b) =>
        sample.findIndex((item) => item.url === a.url) -
        sample.findIndex((item) => item.url === b.url),
    );
    const input: PerformanceAuditInput = {
      origin: session.origin,
      strategy: STRATEGY,
      source,
      pages,
      originField: measured.originField,
    };
    return this.audit.execute({
      context: {
        testRunId: session.testRunId,
        organizationId: session.organizationId,
        projectId: session.projectId,
        configuration: session.configuration,
      },
      module: 'SEO',
      rules: PERFORMANCE_RULES,
      input,
      // A sample of templates: issues on pages outside it stay open until measured again.
      complete: false,
      facts: () => ({
        kind: 'PERFORMANCE',
        strategy: STRATEGY,
        source,
        pages,
        origin: measured.originField,
        fieldDataQueried: source === 'PAGESPEED',
      }),
    });
  }

  /** Google measures public stores when we have a key; our worker covers the rest if allowed. */
  private sourceFor(session: StorefrontSession): PerformanceSource | null {
    if (this.google.configured && !session.passwordProtected) {
      return 'PAGESPEED';
    }
    return this.local.enabled ? 'LOCAL' : null;
  }

  private async withPagespeed(
    sample: readonly CrawledPage[],
    origin: string,
  ): Promise<Measurements> {
    const pages: PerformancePage[] = [];
    let quotaHit = false;
    let next = 0;
    const worker = async () => {
      while (next < sample.length) {
        const target = sample[next];
        next += 1;
        if (target) {
          pages.push(
            await this.measureWithPagespeed(target, () => {
              quotaHit = true;
            }),
          );
        }
      }
    };
    const [originField] = await Promise.all([
      this.field({ origin }),
      Promise.all(Array.from({ length: Math.min(PAGESPEED_CONCURRENCY, sample.length) }, worker)),
    ]);
    return { pages, originField, quotaHit };
  }

  private async measureWithPagespeed(
    target: CrawledPage,
    onQuota: () => void,
  ): Promise<PerformancePage> {
    const [lab, field] = await Promise.all([
      this.google.lab(target.url, STRATEGY).then(
        (run) => ({ run, error: null }),
        (error: unknown) => {
          if (error instanceof PerformanceQuotaError) {
            onQuota();
          }
          return { run: null, error: messageOf(error) };
        },
      ),
      this.field({ url: target.url }),
    ]);
    return this.page(target, lab.run, lab.error, field);
  }

  /** One page after another: the service runs a single Lighthouse at a time anyway. */
  private async withLocalLighthouse(
    sample: readonly CrawledPage[],
    session: StorefrontSession,
  ): Promise<Measurements> {
    const cookies = await session.storefrontCookies();
    const pages: PerformancePage[] = [];
    for (const target of sample) {
      if (!(await session.admitted())) {
        pages.push(this.page(target, null, 'The store’s bot protection keeps the audit out', null));
        continue;
      }
      try {
        pages.push(this.page(target, await this.local.measure(target.url, cookies), null, null));
      } catch (error) {
        pages.push(this.page(target, null, messageOf(error), null));
      }
    }
    return { pages, originField: null, quotaHit: false };
  }

  private page(
    target: CrawledPage,
    run: LabRun | null,
    error: string | null,
    field: FieldMetrics | null,
  ): PerformancePage {
    return {
      url: target.url,
      pageType: target.pageType,
      lab: run?.lab ?? null,
      field,
      opportunities: run?.opportunities ?? [],
      error: run ? null : error,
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
