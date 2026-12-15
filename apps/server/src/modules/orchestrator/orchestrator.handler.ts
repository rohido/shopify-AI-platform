import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type AuditModule,
  auditConfigurationSchema,
  DISCOVERY_JOB_TYPE,
  isTerminalRunStatus,
  MODULE_JOBS,
  ORCHESTRATOR_JOBS,
  QUEUES,
  runJobPayloadSchema,
  SHOPIFY_SYNC_JOB_TYPE,
  TERMINAL_RUN_STATUSES,
  type TestRunStatus,
} from '@qa/core';
import { overallScore } from '@qa/engine';
import type { Job } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DEFAULT_JOB_OPTIONS, QueueService } from '../../common/queue/queue.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { UsageService } from '../plans/usage.service.js';
import { RunProgressService } from '../run-progress/run-progress.service.js';

/** Modules that audit synced store data rather than crawled pages. */
const STORE_DATA_MODULES: ReadonlySet<AuditModule> = new Set(['CONTENT']);

/** BullMQ custom ids must not contain ':' — use a double underscore separator. */
const jobId = (testRunId: string, suffix: string): string => `${testRunId}__${suffix}`;

/**
 * Drives a run: `run.start` fans module jobs out as children of a `run.finalize` flow parent
 * (BullMQ flow = fan-out/fan-in); `run.finalize` derives COMPLETED / PARTIAL / FAILED once every
 * child finished. Children never fail the parent, so one broken module can't hide the others.
 */
@Injectable()
export class OrchestratorHandler implements QueueHandler {
  readonly queue = QUEUES.orchestrator;
  private readonly logger = new Logger(OrchestratorHandler.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly progress: RunProgressService,
    private readonly usage: UsageService,
  ) {}

  async handle(job: Job): Promise<void> {
    const { testRunId } = runJobPayloadSchema.parse(job.data);
    switch (job.name) {
      case ORCHESTRATOR_JOBS.start:
        return this.start(testRunId);
      case ORCHESTRATOR_JOBS.prepared:
        return this.prepared(testRunId);
      case ORCHESTRATOR_JOBS.finalize:
        return this.finalize(testRunId);
      default:
        throw new Error(`Unknown orchestrator job "${job.name}"`);
    }
  }

  /**
   * Stage 1 (Flow A): discovery runs first; `run.prepared` fires when it finished either way.
   * Idempotent: job rows and flow ids are deterministic, so a crash at any point is safe to retry.
   */
  private async start(testRunId: string): Promise<void> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: { status: true, modules: true, projectId: true },
    });
    if (run?.status !== 'PENDING') {
      this.logger.debug({ testRunId, status: run?.status }, 'Run not pending; start skipped');
      return;
    }
    // A connected store is synced next to discovery, so every audit records its data snapshot.
    const integration = await this.prisma.projectIntegration.findUnique({
      where: { projectId: run.projectId },
      select: { status: true },
    });
    const syncStore = integration?.status === 'ACTIVE';
    // All job rows exist from the start so the UI can show the full plan immediately.
    await this.prisma.testJob.createMany({
      data: [
        { testRunId, jobType: DISCOVERY_JOB_TYPE, queueName: QUEUES.discovery, module: null },
        ...(syncStore
          ? [
              {
                testRunId,
                jobType: SHOPIFY_SYNC_JOB_TYPE,
                queueName: QUEUES.shopifySync,
                module: null,
              },
            ]
          : []),
        ...this.moduleSpecs(run.modules).map((spec) => ({
          testRunId,
          jobType: spec.jobType,
          queueName: spec.queue,
          module: spec.module,
        })),
      ],
      skipDuplicates: true,
    });
    await this.queues.flows().add({
      name: ORCHESTRATOR_JOBS.prepared,
      queueName: QUEUES.orchestrator,
      data: { testRunId },
      opts: { ...DEFAULT_JOB_OPTIONS, jobId: jobId(testRunId, 'prepared') },
      children: [
        {
          name: DISCOVERY_JOB_TYPE,
          queueName: QUEUES.discovery,
          data: { testRunId, jobType: DISCOVERY_JOB_TYPE },
          opts: {
            ...DEFAULT_JOB_OPTIONS,
            attempts: 2,
            jobId: jobId(testRunId, DISCOVERY_JOB_TYPE),
            ignoreDependencyOnFailure: true,
          },
        },
        ...(syncStore
          ? [
              {
                name: SHOPIFY_SYNC_JOB_TYPE,
                queueName: QUEUES.shopifySync,
                data: { testRunId, jobType: SHOPIFY_SYNC_JOB_TYPE },
                opts: {
                  ...DEFAULT_JOB_OPTIONS,
                  attempts: 2,
                  jobId: jobId(testRunId, SHOPIFY_SYNC_JOB_TYPE),
                  ignoreDependencyOnFailure: true,
                },
              },
            ]
          : []),
      ],
    });
    await this.prisma.testRun.updateMany({
      where: { id: testRunId, status: 'PENDING' },
      data: { status: 'DISCOVERING', startedAt: new Date() },
    });
    await this.progress.publish(testRunId);
  }

  /**
   * Stage 2 (Flow B): module jobs fan out once discovery (and the store sync) finished. Without a
   * crawl, the store-data module (CONTENT) can still run on a freshly synced store; everything
   * else is skipped. Only when nothing can run does the whole audit fail.
   */
  private async prepared(testRunId: string): Promise<void> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: { status: true, modules: true },
    });
    if (!run || isTerminalRunStatus(run.status)) {
      return;
    }
    const stages = await this.prisma.testJob.findMany({
      where: { testRunId, jobType: { in: [DISCOVERY_JOB_TYPE, SHOPIFY_SYNC_JOB_TYPE] } },
      select: { jobType: true, status: true, errorMessage: true },
    });
    const discovery = stages.find((job) => job.jobType === DISCOVERY_JOB_TYPE);
    const storeSynced = stages.some(
      (job) => job.jobType === SHOPIFY_SYNC_JOB_TYPE && job.status === 'COMPLETED',
    );
    const crawled = discovery?.status === 'COMPLETED';
    const specs = this.moduleSpecs(run.modules);
    const runnable = crawled
      ? specs
      : specs.filter((spec) => storeSynced && STORE_DATA_MODULES.has(spec.module));
    if (!crawled) {
      const message = discovery?.errorMessage ?? 'Page discovery did not complete';
      const now = new Date();
      await this.prisma.testJob.updateMany({
        where: {
          testRunId,
          status: 'PENDING',
          jobType: { notIn: runnable.map((spec) => spec.jobType) },
        },
        data: {
          status: 'SKIPPED',
          completedAt: now,
          result: toJsonObject({ reason: 'DISCOVERY_FAILED', message }),
        },
      });
      if (runnable.length === 0) {
        await this.end(testRunId, { status: 'FAILED', completedAt: now, errorMessage: message });
        await this.progress.publish(testRunId);
        return;
      }
    }
    await this.queues.flows().add({
      name: ORCHESTRATOR_JOBS.finalize,
      queueName: QUEUES.orchestrator,
      data: { testRunId },
      opts: { ...DEFAULT_JOB_OPTIONS, jobId: jobId(testRunId, 'finalize') },
      children: runnable.map((spec) => ({
        name: spec.jobType,
        queueName: spec.queue,
        data: { testRunId, jobType: spec.jobType, module: spec.module },
        opts: {
          ...DEFAULT_JOB_OPTIONS,
          jobId: jobId(testRunId, spec.jobType),
          ignoreDependencyOnFailure: true,
        },
      })),
    });
    await this.prisma.testRun.updateMany({
      where: { id: testRunId, status: 'DISCOVERING' },
      data: { status: 'RUNNING' },
    });
    await this.progress.publish(testRunId);
  }

  private moduleSpecs(modules: readonly AuditModule[]) {
    return modules.flatMap((module) => MODULE_JOBS[module].map((spec) => ({ ...spec, module })));
  }

  private async finalize(testRunId: string): Promise<void> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: { status: true, configuration: true },
    });
    if (!run || isTerminalRunStatus(run.status)) {
      await this.progress.publish(testRunId);
      return;
    }
    const now = new Date();
    // A job that never reported (e.g. its worker died) counts as failed, never as passed.
    await this.prisma.testJob.updateMany({
      where: { testRunId, status: { in: ['PENDING', 'RUNNING'] } },
      data: { status: 'FAILED', errorMessage: 'Job did not report a result', completedAt: now },
    });
    const jobs = await this.prisma.testJob.findMany({
      where: { testRunId },
      select: { status: true },
    });
    const failed = jobs.filter((job) => job.status === 'FAILED').length;
    const status: TestRunStatus =
      failed === 0 ? 'COMPLETED' : failed === jobs.length ? 'FAILED' : 'PARTIAL';
    const counts = Object.fromEntries(
      ['COMPLETED', 'FAILED', 'SKIPPED', 'CANCELLED'].map((state) => [
        state.toLowerCase(),
        jobs.filter((job) => job.status === state).length,
      ]),
    );
    const syncJob = await this.prisma.testJob.findUnique({
      where: { testRunId_jobType: { testRunId, jobType: SHOPIFY_SYNC_JOB_TYPE } },
      select: { result: true },
    });
    const snapshotAt = (syncJob?.result as { snapshotAt?: unknown } | null)?.snapshotAt;
    const summaries = await this.prisma.moduleSummary.findMany({
      where: { testRunId },
      select: { module: true, score: true },
    });
    const scores = {
      overall: overallScore(summaries.map((summary) => summary.score)),
      modules: Object.fromEntries(summaries.map((summary) => [summary.module, summary.score])),
    };
    const ended = await this.end(testRunId, {
      status,
      completedAt: now,
      summary: toJsonObject({
        jobs: { total: jobs.length, ...counts },
        scores,
        ...(typeof snapshotAt === 'string' ? { storeSnapshotAt: snapshotAt } : {}),
      }),
      ...(status === 'FAILED' ? { errorMessage: 'All audit jobs failed' } : {}),
    });
    if (ended && status !== 'FAILED') {
      await this.requestAiSummary(testRunId, run.configuration);
    }
    await this.progress.publish(testRunId);
    if (ended) {
      // Audit emails (P6-05); the job id makes a retried finalize send them once.
      await this.queues.get(QUEUES.notifications).add(
        'audit.finished',
        { testRunId },
        {
          jobId: `notify__${testRunId}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 10_000 },
          removeOnComplete: true,
        },
      );
    }
  }

  /**
   * Ends the audit and meters what it used (P13-01) in one transaction, so it is counted exactly
   * once. False when it had ended already: a cancellation that landed meanwhile wins.
   */
  private end(testRunId: string, data: Prisma.TestRunUpdateManyMutationInput): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.testRun.updateMany({
        where: { id: testRunId, status: { notIn: [...TERMINAL_RUN_STATUSES] } },
        data,
      });
      if (count === 0) {
        return false;
      }
      await this.usage.recordAudit(tx, testRunId);
      return true;
    });
  }

  /**
   * Asks for the AI summary of a finished audit (P12-03): only with an AI provider and the audit's
   * consent. Marked pending first, so the audit page knows one is on its way.
   */
  private async requestAiSummary(testRunId: string, configuration: unknown): Promise<void> {
    const parsed = auditConfigurationSchema.safeParse(configuration);
    if (this.config.ai.apiKey === null || (parsed.success && !parsed.data.enableAiAnalysis)) {
      return;
    }
    await this.prisma.testRun.update({
      where: { id: testRunId },
      data: {
        aiSummary: toJsonObject({ status: 'PENDING', requestedAt: new Date().toISOString() }),
      },
    });
    await this.queues.get(QUEUES.aiSummary).add(
      'ai.summary',
      { testRunId },
      {
        jobId: `ai-summary__${testRunId}`,
        attempts: 2,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
      },
    );
  }
}
