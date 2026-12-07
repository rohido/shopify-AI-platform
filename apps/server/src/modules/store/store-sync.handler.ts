import { Injectable, Logger } from '@nestjs/common';
import {
  QUEUES,
  SHOPIFY_SYNC_JOB_TYPE,
  type StoreSyncJobPayload,
  storeSyncJobPayloadSchema,
} from '@qa/core';
import { ShopifyApiError, ShopifyAuthError, type StoreSyncResult, syncStore } from '@qa/shopify';
import { type Job, UnrecoverableError } from 'bullmq';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { withLock } from '../../common/redis/lock.js';
import { RedisService } from '../../common/redis/redis.module.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { type ModuleJobOutcome, ModuleJobRunner } from '../orchestrator/module-job.runner.js';
import { ShopifyAccessService } from './shopify-access.service.js';
import { StoreDataWriter } from './store-data.writer.js';

/** Longest a sync may hold the project lock (a crashed worker's lock expires after this). */
const SYNC_LOCK_TTL_MS = 60 * 60_000;
/** How long a sync waits for the project's running sync before giving up (job retries later). */
const SYNC_LOCK_WAIT_MS = 30 * 60_000;
/**
 * Incremental syncs re-read a few minutes before the last sync started: Shopify's clock and ours
 * can differ, and re-reading is harmless (upserts are idempotent).
 */
const INCREMENTAL_OVERLAP_MS = 5 * 60_000;

interface ActiveIntegration {
  id: string;
  organizationId: string;
  projectId: string;
  shopDomain: string;
}

const describe = (error: unknown): string =>
  error instanceof ShopifyAuthError || error instanceof ShopifyApiError || error instanceof Error
    ? error.message.slice(0, 500)
    : 'Store sync failed';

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
  ) {}

  async handle(job: Job): Promise<void> {
    if (job.name === SHOPIFY_SYNC_JOB_TYPE) {
      return this.runner.run(job, ({ testRunId }) => this.auditStage(testRunId));
    }
    await this.standalone(storeSyncJobPayloadSchema.parse(job.data));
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
    const syncRun = await this.prisma.syncRun.create({
      data: {
        organizationId: integration.organizationId,
        projectId: integration.projectId,
        testRunId,
        trigger: 'AUDIT',
      },
      select: { id: true },
    });
    const result = await this.perform(integration, syncRun.id, null);
    return {
      status: 'COMPLETED',
      result: {
        syncRunId: syncRun.id,
        counts: result.counts,
        skippedLines: result.skipped,
        snapshotAt: result.completedAt.toISOString(),
      },
    };
  }

  private async standalone(payload: StoreSyncJobPayload): Promise<void> {
    const integration = await this.activeIntegration(payload.projectId);
    if (!integration) {
      if (payload.syncRunId) {
        await this.prisma.syncRun.updateMany({
          where: { id: payload.syncRunId, status: { in: ['PENDING', 'RUNNING'] } },
          data: {
            status: 'FAILED',
            errorMessage: 'The store is not connected',
            completedAt: new Date(),
          },
        });
      }
      return;
    }
    let syncRunId = payload.syncRunId;
    let updatedSince: Date | null = null;
    if (!syncRunId) {
      const last = await this.prisma.syncRun.findFirst({
        where: { projectId: payload.projectId, status: 'COMPLETED' },
        orderBy: { startedAt: 'desc' },
        select: { startedAt: true },
      });
      // Without a previous complete sync, an "incremental" sync would miss everything: go full.
      const lastStart = last?.startedAt;
      updatedSince =
        payload.incremental && lastStart
          ? new Date(lastStart.getTime() - INCREMENTAL_OVERLAP_MS)
          : null;
      syncRunId = (
        await this.prisma.syncRun.create({
          data: {
            organizationId: integration.organizationId,
            projectId: integration.projectId,
            trigger: 'WEBHOOK',
            updatedSince,
          },
          select: { id: true },
        })
      ).id;
    }
    await this.perform(integration, syncRunId, updatedSince);
  }

  /**
   * One sync per project at a time (shared by every worker): overlapping full syncs would race
   * on upserts and pruning. Later syncs wait for the running one, then read fresh data themselves.
   */
  private perform(
    integration: ActiveIntegration,
    syncRunId: string,
    updatedSince: Date | null,
  ): Promise<StoreSyncResult & { completedAt: Date }> {
    return withLock(
      this.redis.client,
      `qa:store-sync:${integration.projectId}`,
      () => this.syncNow(integration, syncRunId, updatedSince),
      { ttlMs: SYNC_LOCK_TTL_MS, waitMs: SYNC_LOCK_WAIT_MS, pollMs: 500 },
    );
  }

  private async syncNow(
    integration: ActiveIntegration,
    syncRunId: string,
    updatedSince: Date | null,
  ): Promise<StoreSyncResult & { completedAt: Date }> {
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
      return { ...result, completedAt };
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

  private async activeIntegration(projectId: string): Promise<ActiveIntegration | null> {
    const integration = await this.prisma.projectIntegration.findUnique({
      where: { projectId },
      select: { id: true, organizationId: true, projectId: true, shopDomain: true, status: true },
    });
    return integration?.status === 'ACTIVE' ? integration : null;
  }
}
