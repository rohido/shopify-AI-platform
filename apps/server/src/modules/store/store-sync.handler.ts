import { Injectable, Logger } from '@nestjs/common';
import {
  QUEUES,
  SHOPIFY_SYNC_JOB_TYPE,
  type StoreSyncJobPayload,
  storeSyncJobPayloadSchema,
} from '@qa/core';
import { ShopifyAuthError, type StoreSyncResult, syncStore } from '@qa/shopify';
import { DelayedError, type Job, UnrecoverableError } from 'bullmq';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { LockBusyError, withLock } from '../../common/redis/lock.js';
import { RedisService } from '../../common/redis/redis.module.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { ShopifyAccessService } from './shopify-access.service.js';
import { StoreDataWriter } from './store-data.writer.js';
import { StoreSyncRequests } from './store-sync-requests.service.js';

/** How long the lock on a store outlives a worker that died while reading it. */
const SYNC_LOCK_TTL_MS = 2 * 60_000;
/** While a store is being read, the next reading looks again after this. */
const LOOK_AGAIN_MS = 5_000;
/**
 * Incremental syncs re-read a few minutes before the last sync started: Shopify's clock and ours
 * can differ, and re-reading is harmless (upserts are idempotent).
 */
const INCREMENTAL_OVERLAP_MS = 5 * 60_000;

interface Integration {
  id: string;
  organizationId: string;
  projectId: string;
  shopDomain: string;
}

/** What a reading starts with, settled once it is its turn. */
interface SyncStart {
  syncRunId: string;
  /** Null: everything is read. */
  updatedSince: Date | null;
}

type SyncOutcome = StoreSyncResult & { syncRunId: string; completedAt: Date };

const describe = (error: unknown): string =>
  error instanceof Error ? error.message.slice(0, 500) : 'Store sync failed';

/**
 * Pulls store data into the store tables (P3-05, P3-08). Runs as an audit stage next to discovery
 * (`shopify-sync`, tracked in test_jobs) or on its own (`store-sync`: connect, "Sync now",
 * webhook-triggered incremental syncs).
 */
@Injectable()
export class StoreSyncHandler implements QueueHandler {
  readonly queue = QUEUES.shopifySync;
  private readonly logger = new Logger(StoreSyncHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly runner: ModuleJobRunner,
    private readonly access: ShopifyAccessService,
    private readonly requests: StoreSyncRequests,
  ) {}

  async handle(job: Job, token?: string): Promise<void> {
    if (job.name === SHOPIFY_SYNC_JOB_TYPE) {
      return this.runner.run(job, ({ testRunId }) =>
        this.inTurn(job, token, () => this.auditStage(testRunId)),
      );
    }
    const payload = storeSyncJobPayloadSchema.parse(job.data);
    if (payload.syncRunId) {
      const { syncRunId } = payload;
      await this.inTurn(job, token, () => this.asked(payload.projectId, syncRunId));
    } else {
      await this.changes(payload);
    }
  }

  /** While another reading of the store runs, the job steps aside, so that other stores get the worker. */
  private async inTurn<T>(job: Job, token: string | undefined, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof LockBusyError)) {
        throw error;
      }
      await job.moveToDelayed(Date.now() + LOOK_AGAIN_MS, token);
      throw new DelayedError();
    }
  }

  private async auditStage(testRunId: string): Promise<ModuleJobOutcome> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: { projectId: true },
    });
    if (!run) {
      throw new UnrecoverableError('Audit not found');
    }
    const integration = await this.activeIntegration(run.projectId);
    if (!integration) {
      return {
        status: 'SKIPPED',
        result: {
          reason: 'NOT_CONNECTED',
          message: 'The store is not connected or needs to be authorized again',
        },
      };
    }
    const { organizationId, projectId } = integration;
    const result = await this.perform(integration, async () => {
      const { id } = await this.prisma.syncRun.create({
        data: { organizationId, projectId, testRunId, trigger: 'AUDIT' },
        select: { id: true },
      });
      return { syncRunId: id, updatedSince: null };
    });
    return {
      status: 'COMPLETED',
      result: {
        syncRunId: result.syncRunId,
        counts: result.counts,
        skippedLines: result.skipped,
        snapshotAt: result.completedAt.toISOString(),
      },
    };
  }

  /** After connecting, or “Sync now”: everything is read. */
  private async asked(projectId: string, syncRunId: string): Promise<void> {
    const integration = await this.activeIntegration(projectId);
    if (!integration) {
      await this.prisma.syncRun.updateMany({
        where: { id: syncRunId, status: { in: ['PENDING', 'RUNNING'] } },
        data: {
          status: 'FAILED',
          errorMessage: 'The store is not connected',
          completedAt: new Date(),
        },
      });
      return;
    }
    await this.perform(integration, async () => ({ syncRunId, updatedSince: null }));
  }

  /** Something changed in the store: what, since the last reading began, is read. */
  private async changes({ projectId, incremental }: StoreSyncJobPayload): Promise<void> {
    const integration = await this.activeIntegration(projectId);
    if (!integration) {
      return;
    }
    try {
      await this.perform(integration, async () => {
        const last = await this.prisma.syncRun.findFirst({
          where: { projectId, status: 'COMPLETED' },
          orderBy: { startedAt: 'desc' },
          select: { startedAt: true },
        });
        // Without a previous complete sync, an "incremental" sync would miss everything: go full.
        const updatedSince =
          incremental && last?.startedAt
            ? new Date(last.startedAt.getTime() - INCREMENTAL_OVERLAP_MS)
            : null;
        const { id } = await this.prisma.syncRun.create({
          data: {
            organizationId: integration.organizationId,
            projectId,
            trigger: 'WEBHOOK',
            updatedSince,
          },
          select: { id: true },
        });
        return { syncRunId: id, updatedSince };
      });
    } catch (error) {
      if (!(error instanceof LockBusyError)) {
        throw error;
      }
      // Together with whatever else changes until then.
      await this.requests.enqueueChanges(projectId);
    }
  }

  /**
   * One sync per project at a time (shared by every worker): overlapping full syncs would race
   * on upserts and pruning. Throws `LockBusyError` while another one runs.
   */
  private perform(integration: Integration, begin: () => Promise<SyncStart>): Promise<SyncOutcome> {
    const { projectId } = integration;
    return withLock(
      this.redis.client,
      `qa:store-sync:${projectId}`,
      async () => {
        const start = await begin();
        // Whatever is still marked as running lost its worker: the lock is ours now.
        await this.prisma.syncRun.updateMany({
          where: { projectId, status: 'RUNNING', id: { not: start.syncRunId } },
          data: { status: 'FAILED', errorMessage: 'It was interrupted', completedAt: new Date() },
        });
        return this.syncNow(integration, start);
      },
      { ttlMs: SYNC_LOCK_TTL_MS, waitMs: 0 },
    );
  }

  private async syncNow(
    integration: Integration,
    { syncRunId, updatedSince }: SyncStart,
  ): Promise<SyncOutcome> {
    await this.prisma.syncRun.update({
      where: { id: syncRunId },
      data: { status: 'RUNNING', startedAt: new Date(), errorMessage: null, completedAt: null },
    });
    const transport = this.access.transport();
    try {
      const client = this.access.client(integration.id, integration.shopDomain, transport);
      const writer = new StoreDataWriter(this.prisma, integration.projectId, syncRunId);
      const result = await syncStore(
        client,
        transport,
        writer,
        updatedSince ? { updatedSince: updatedSince.toISOString() } : {},
      );
      // Prune only after a clean full sync: a skipped line must never delete a real record.
      if (!updatedSince && result.skipped === 0) {
        await writer.prune();
      }
      await writer.nameChannels();
      if (result.warnings.length > 0) {
        this.logger.warn(
          { projectId: integration.projectId, syncRunId, warnings: result.warnings },
          'Store sync left out optional data',
        );
      }
      const completedAt = new Date();
      await this.prisma.syncRun.update({
        where: { id: syncRunId },
        data: {
          status: 'COMPLETED',
          counts: toJsonObject(result.counts),
          skippedLines: result.skipped,
          completedAt,
        },
      });
      return { ...result, syncRunId, completedAt };
    } catch (error) {
      this.logger.warn(
        { err: error, projectId: integration.projectId, syncRunId },
        'Store sync failed',
      );
      await this.prisma.syncRun.update({
        where: { id: syncRunId },
        data: { status: 'FAILED', errorMessage: describe(error), completedAt: new Date() },
      });
      // Retrying can't fix a dead token; the connection is already flagged for re-authorization.
      throw error instanceof ShopifyAuthError ? new UnrecoverableError(describe(error)) : error;
    } finally {
      await transport.fetcher.close();
    }
  }

  private async activeIntegration(projectId: string): Promise<Integration | null> {
    const integration = await this.prisma.projectIntegration.findUnique({
      where: { projectId },
      select: { id: true, organizationId: true, projectId: true, shopDomain: true, status: true },
    });
    return integration?.status === 'ACTIVE' ? integration : null;
  }
}
