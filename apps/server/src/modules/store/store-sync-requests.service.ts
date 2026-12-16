import { Injectable } from '@nestjs/common';
import { QUEUES, STORE_SYNC_JOB, type StoreSyncJobPayload, type SyncTrigger } from '@qa/core';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { DEFAULT_JOB_OPTIONS, QueueService } from '../../common/queue/queue.service.js';
import { syncRunSelect } from './store.mapper.js';

/** Changes are gathered: one incremental sync per store and window. */
const CHANGES_WINDOW_MS = 30_000;
/** A reading that was asked for longer ago, and hasn't ended, got lost: the next one doesn't wait for it. */
export const SYNC_LOST_AFTER_MS = 2 * 60 * 60_000;

/**
 * Deliveries within one window share a job id (BullMQ ignores the duplicates) and sync when the
 * window closes. A delivery that arrives while an earlier window's sync is already running lands in
 * the next window instead of being swallowed by the running job's id.
 */
export function changesSlot(projectId: string, now: number): { jobId: string; delay: number } {
  const slot = Math.floor(now / CHANGES_WINDOW_MS);
  return {
    jobId: `store-sync__webhook__${projectId}__${slot}`,
    delay: (slot + 1) * CHANGES_WINDOW_MS - now,
  };
}

/** Asks the worker to read the store's data, all of it or what changed. */
@Injectable()
export class StoreSyncRequests {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
  ) {}

  async enqueue(organizationId: string, projectId: string, trigger: SyncTrigger) {
    const run = await this.prisma.syncRun.create({
      data: { organizationId, projectId, trigger },
      select: syncRunSelect,
    });
    const payload: StoreSyncJobPayload = { projectId, syncRunId: run.id, incremental: false };
    await this.queues.get(QUEUES.shopifySync).add(STORE_SYNC_JOB, payload, {
      ...DEFAULT_JOB_OPTIONS,
      attempts: 2,
      jobId: `store-sync__${run.id}`,
    });
    return run;
  }

  async enqueueChanges(projectId: string): Promise<void> {
    const payload: StoreSyncJobPayload = { projectId, incremental: true };
    const { jobId, delay } = changesSlot(projectId, Date.now());
    await this.queues.get(QUEUES.shopifySync).add(STORE_SYNC_JOB, payload, {
      jobId,
      delay,
      attempts: 2,
      removeOnComplete: true,
      removeOnFail: true,
    });
  }
}
