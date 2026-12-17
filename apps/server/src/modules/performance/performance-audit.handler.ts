import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type FieldMetrics,
  type PerformancePage,
  type PerformanceSource,
  type PerformanceStrategy,
  QUEUES,
} from '@qa/core';
import {
  bestOfRuns,
  type CrawledPage,
  needsAnotherRun,
  PERFORMANCE_RULES,
  type PerformanceAuditInput,
  performanceSample,
} from '@qa/engine';
import type { Job } from 'bullmq';
import { inParallel } from '../../common/concurrency/in-parallel.js';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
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

interface Rounds {
  concurrency: number;
  /** One run of a page: what it measured, or why it couldn't. */
  measure: (target: CrawledPage) => Promise<PerformancePage>;
  /** Whether pages may still be measured again. */
  goOn: () => Promise<boolean>;
}

/**
 * Performance (P7-04, part of SEO): one page per key template, measured by PageSpeed Insights
 * (mobile lab run) and the Chrome UX Report (real users) — or, when PageSpeed Insights can't reach
 * the store or has no key, by Lighthouse on this worker (P7-06, lab only) — then judged by the
 * performance rules. A page that comes out slow is measured again before anybody is told (S-019).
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
    @Inject(APP_CONFIG) private readonly config: AppConfig,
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
    const { pages, originField, quotaHit } =
      source === 'PAGESPEED'
        ? await this.withPagespeed(sample, session)
        : await this.withLocalLighthouse(sample, session);
    if (quotaHit && pages.every((page) => page.lab === null)) {
      return skipped(
        'QUOTA',
        'The PageSpeed Insights quota is exhausted; the next audit will measure again',
      );
    }
    const input: PerformanceAuditInput = {
      origin: session.origin,
      strategy: STRATEGY,
      source,
      pages,
      originField,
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
        origin: originField,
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
    session: StorefrontSession,
  ): Promise<Measurements> {
    const [originField, ...fields] = await Promise.all([
      this.field({ origin: session.origin }),
      ...sample.map(({ url }) => this.field({ url })),
    ]);
    const ofUsers = new Map(sample.map(({ url }, index) => [url, fields[index] ?? null]));
    let quotaHit = false;
    const pages = await this.inRounds(sample, {
      concurrency: PAGESPEED_CONCURRENCY,
      measure: async (target) => {
        const field = ofUsers.get(target.url) ?? null;
        try {
          return this.page(target, await this.google.lab(target.url, STRATEGY), null, field);
        } catch (error) {
          quotaHit ||= error instanceof PerformanceQuotaError;
          return this.page(target, null, messageOf(error), field);
        }
      },
      goOn: async () => !quotaHit && !(await session.wait.shouldStop?.()),
    });
    return { pages, originField: originField ?? null, quotaHit };
  }

  /** One page after another: each run has the machine to itself anyway. */
  private async withLocalLighthouse(
    sample: readonly CrawledPage[],
    session: StorefrontSession,
  ): Promise<Measurements> {
    const cookies = await session.storefrontCookies();
    const pages = await this.inRounds(sample, {
      concurrency: 1,
      measure: async (target) => {
        if (!(await session.admitted())) {
          return this.page(target, null, 'The store’s bot protection keeps the audit out', null);
        }
        try {
          return this.page(target, await this.local.measure(target.url, cookies), null, null);
        } catch (error) {
          return this.page(target, null, messageOf(error), null);
        }
      },
      goOn: async () => !(await session.wait.shouldStop?.()),
    });
    return { pages, originField: null, quotaHit: false };
  }

  /**
   * Measures every page once, then again those that couldn't be measured or came out slow, until a
   * run shows them well or the limits are reached. In rounds, so that a page's next run isn't in
   * the same bad moment as its last one. The pages come back in the sample's order.
   */
  private async inRounds(
    sample: readonly CrawledPage[],
    { concurrency, measure, goOn }: Rounds,
  ): Promise<PerformancePage[]> {
    const { max, timeLimitMs } = this.config.performanceRuns;
    const deadline = performance.now() + timeLimitMs;
    const best = new Map<string, PerformancePage>();
    let left = sample;
    for (let round = 1; round <= max && left.length > 0; round += 1) {
      await inParallel(left, concurrency, async (target) => {
        const before = best.get(target.url);
        if (before && (performance.now() > deadline || !(await goOn()))) {
          return;
        }
        const page = await measure(target);
        best.set(target.url, before ? bestOfRuns(before, page) : page);
      });
      left = left.filter(({ url }) => {
        const page = best.get(url);
        return page !== undefined && needsAnotherRun(page);
      });
    }
    return sample.flatMap(({ url }) => best.get(url) ?? []);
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
      runs: run ? 1 : 0,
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
