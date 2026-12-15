import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { QUEUES } from '@qa/core';
import type { Job } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { before, DAY_MS } from '../../common/time/day.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import {
  FAILURE_DIGEST_JOB,
  failureDigestSchema,
  JobFailuresService,
} from '../operations/job-failures.service.js';
import { TestRunsService } from '../test-runs/test-runs.service.js';
import { ErasureService } from './erasure.service.js';
import { EvidenceRetentionService } from './evidence-retention.service.js';

export const MAINTENANCE_JOB = 'maintenance.run';
const SCHEDULER_ID = 'maintenance';

/** Dispatched outbox rows are only kept to look into a delivery. */
const OUTBOX_RETENTION_MS = 7 * DAY_MS;
/** No audit takes a day, waiting for its turn included. */
const ABANDONED_AFTER_MS = DAY_MS;

/**
 * The platform's housekeeping. The nightly clean-up (P13-10, D-076) erases what was deleted once its
 * grace period is over, ages evidence, ends audits whose jobs got lost and drops rows nothing reads
 * any more. Each part runs even when another fails, and the job fails at the end if one did, so it
 * is retried and shows up among failed jobs. The same queue sends the operators' digest of failed
 * jobs (P13-05).
 */
@Injectable()
export class MaintenanceHandler implements QueueHandler, OnApplicationBootstrap {
  readonly queue = QUEUES.maintenance;
  private readonly logger = new Logger(MaintenanceHandler.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly erasure: ErasureService,
    private readonly evidence: EvidenceRetentionService,
    private readonly auditLog: AuditLogService,
    private readonly failures: JobFailuresService,
    private readonly testRuns: TestRunsService,
  ) {}

  /** Whichever worker consumes the queue keeps its schedule, with the pattern configured now. */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.workerQueues.includes(this.queue)) {
      return;
    }
    await this.queues
      .get(this.queue)
      .upsertJobScheduler(
        SCHEDULER_ID,
        { pattern: this.config.retention.cron, tz: 'UTC' },
        { name: MAINTENANCE_JOB },
      );
  }

  async handle(job: Job): Promise<void> {
    if (job.name === FAILURE_DIGEST_JOB) {
      await this.failures.sendDigest(failureDigestSchema.parse(job.data).since);
      return;
    }
    await this.cleanUp(new Date());
  }

  private async cleanUp(now: Date): Promise<void> {
    const { graceMs, evidenceMs, pageCopiesMs } = this.config.retention;
    const parts: Record<string, () => Promise<number>> = {
      workspaces: () => this.eraseWorkspaces(before(now, graceMs)),
      projects: () => this.eraseProjects(before(now, graceMs)),
      stores: () => this.eraseStores(now),
      pageCopies: () => this.evidence.expirePageCopies(before(now, pageCopiesMs)),
      evidence: () => this.evidence.expireEvidence(before(now, evidenceMs)),
      rows: () => this.dropStaleRows(now, before(now, evidenceMs)),
      abandonedAudits: () => this.testRuns.stopAbandoned(before(now, ABANDONED_AFTER_MS)),
    };
    const failed: string[] = [];
    for (const [part, run] of Object.entries(parts)) {
      try {
        const removed = await run();
        this.logger.log({ part, removed }, 'Maintenance part finished');
      } catch (error) {
        failed.push(part);
        this.logger.error({ err: error, part }, 'Maintenance part failed');
      }
    }
    if (failed.length > 0) {
      throw new Error(`Maintenance failed for: ${failed.join(', ')}`);
    }
  }

  private async eraseWorkspaces(deletedBefore: Date): Promise<number> {
    const workspaces = await this.prisma.organization.findMany({
      where: { deletedAt: { lte: deletedBefore } },
      select: { id: true },
    });
    for (const { id } of workspaces) {
      await this.erasure.eraseWorkspace(id);
    }
    return workspaces.length;
  }

  private async eraseProjects(deletedBefore: Date): Promise<number> {
    const projects = await this.prisma.project.findMany({
      where: { deletedAt: { lte: deletedBefore } },
      select: { id: true, organizationId: true, name: true },
    });
    for (const { id, organizationId, name } of projects) {
      await this.erasure.eraseProject(id);
      await this.auditLog.record({
        action: 'project.erased',
        organizationId,
        resourceType: 'project',
        resourceId: id,
        metadata: { name },
      });
    }
    return projects.length;
  }

  /** Stores whose app has been gone for the grace period and wasn't connected again. */
  private async eraseStores(dueBefore: Date): Promise<number> {
    const projects = await this.prisma.project.findMany({
      where: { storeErasureDueAt: { lte: dueBefore } },
      select: { id: true, organizationId: true },
    });
    for (const { id, organizationId } of projects) {
      await this.prisma.projectIntegration.deleteMany({
        where: { projectId: id, status: 'DISCONNECTED' },
      });
      await this.erasure.eraseStoreRecords(id);
      await this.auditLog.record({
        action: 'integration.data_erased',
        organizationId,
        resourceType: 'project',
        resourceId: id,
      });
    }
    return projects.length;
  }

  /** Sessions that ended, AI answers past their time, delivered outbox rows and old email records. */
  private async dropStaleRows(now: Date, emailsBefore: Date): Promise<number> {
    const results = await Promise.all([
      this.prisma.session.deleteMany({ where: { expiresAt: { lt: now } } }),
      this.prisma.aiResult.deleteMany({ where: { expiresAt: { lt: now } } }),
      this.prisma.outboxEvent.deleteMany({
        where: { status: 'DISPATCHED', dispatchedAt: { lt: before(now, OUTBOX_RETENTION_MS) } },
      }),
      this.prisma.emailMessage.deleteMany({ where: { createdAt: { lt: emailsBefore } } }),
    ]);
    return results.reduce((total, { count }) => total + count, 0);
  }
}
