import { Injectable } from '@nestjs/common';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { RunProgressService } from '../run-progress/run-progress.service.js';

export type FinishedJobStatus = 'COMPLETED' | 'SKIPPED';

const CANCEL_CHECK_TTL_MS = 2_000;

/** Persists module-job state transitions and broadcasts progress after each one. */
@Injectable()
export class RunLifecycleService {
  private readonly cancelChecks = new Map<string, { at: number; cancelled: boolean }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly progress: RunProgressService,
  ) {}

  /** Cheap cancellation probe for long jobs (cached for 2 s per run). */
  async isCancelled(testRunId: string): Promise<boolean> {
    const cached = this.cancelChecks.get(testRunId);
    if (cached && Date.now() - cached.at < CANCEL_CHECK_TTL_MS) {
      return cached.cancelled;
    }
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: { status: true },
    });
    const cancelled = !run || run.status === 'CANCELLED';
    this.cancelChecks.set(testRunId, { at: Date.now(), cancelled });
    return cancelled;
  }

  /** Stores intermediate results (e.g. live crawl counters) on a running job. */
  async updateJobResult(
    testRunId: string,
    jobType: string,
    result: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.testJob.updateMany({
      where: { testRunId, jobType, status: 'RUNNING' },
      data: { result: toJsonObject(result) },
    });
    await this.progress.publish(testRunId);
  }

  /**
   * Marks the job RUNNING. Returns false — and marks the job CANCELLED — when the run is gone or
   * was cancelled, so the caller stops before doing any work.
   */
  async beginJob(testRunId: string, jobType: string): Promise<boolean> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: { status: true },
    });
    if (!run || run.status === 'CANCELLED') {
      await this.updateJob(testRunId, jobType, { status: 'CANCELLED', completedAt: new Date() });
      return false;
    }
    await this.updateJob(testRunId, jobType, {
      status: 'RUNNING',
      startedAt: new Date(),
      attempts: { increment: 1 },
      errorMessage: null,
    });
    return true;
  }

  async finishJob(
    testRunId: string,
    jobType: string,
    status: FinishedJobStatus,
    result?: Record<string, unknown>,
  ): Promise<void> {
    await this.updateJob(testRunId, jobType, {
      status,
      completedAt: new Date(),
      ...(result ? { result: toJsonObject(result) } : {}),
    });
  }

  /** Back in line, as if it hadn't begun. */
  async postponeJob(testRunId: string, jobType: string): Promise<void> {
    await this.updateJob(testRunId, jobType, {
      status: 'PENDING',
      startedAt: null,
      attempts: { decrement: 1 },
    });
  }

  /** Records a failure; only the final attempt marks the job FAILED, earlier ones wait for retry. */
  async failJob(
    testRunId: string,
    jobType: string,
    message: string,
    final: boolean,
  ): Promise<void> {
    await this.updateJob(testRunId, jobType, {
      status: final ? 'FAILED' : 'PENDING',
      errorMessage: message.slice(0, 2000),
      ...(final ? { completedAt: new Date() } : {}),
    });
  }

  private async updateJob(
    testRunId: string,
    jobType: string,
    data: Prisma.TestJobUpdateManyMutationInput,
  ): Promise<void> {
    // Terminal job states are never overwritten (e.g. a cancel that raced a late result).
    await this.prisma.testJob.updateMany({
      where: { testRunId, jobType, status: { in: ['PENDING', 'RUNNING'] } },
      data,
    });
    await this.progress.publish(testRunId);
  }
}
