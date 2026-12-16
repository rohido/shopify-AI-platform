import { Injectable } from '@nestjs/common';
import { type StageJobPayload, stageJobPayloadSchema } from '@qa/core';
import { DelayedError, type Job, UnrecoverableError } from 'bullmq';
import { type FinishedJobStatus, RunLifecycleService } from './run-lifecycle.service.js';

export interface ModuleJobOutcome {
  status: FinishedJobStatus;
  result?: Record<string, unknown>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Shared lifecycle for every tracked job (discovery, sync, audit modules): cancellation check →
 * work → result/failure. Handlers only implement `work`. Throw bullmq's UnrecoverableError for
 * failures that retrying can't fix (wrong password, private address) — they fail immediately.
 */
@Injectable()
export class ModuleJobRunner {
  constructor(private readonly lifecycle: RunLifecycleService) {}

  async run(
    job: Job,
    work: (payload: StageJobPayload) => Promise<ModuleJobOutcome>,
  ): Promise<void> {
    const payload = stageJobPayloadSchema.parse(job.data);
    if (!(await this.lifecycle.beginJob(payload.testRunId, payload.jobType))) {
      return;
    }
    try {
      const outcome = await work(payload);
      await this.lifecycle.finishJob(
        payload.testRunId,
        payload.jobType,
        outcome.status,
        outcome.result,
      );
    } catch (error) {
      if (error instanceof DelayedError) {
        // The work put itself off; it begins anew when its turn comes.
        await this.lifecycle.postponeJob(payload.testRunId, payload.jobType);
        throw error;
      }
      const finalAttempt =
        error instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      await this.lifecycle.failJob(
        payload.testRunId,
        payload.jobType,
        errorMessage(error),
        finalAttempt,
      );
      throw error;
    }
  }
}
