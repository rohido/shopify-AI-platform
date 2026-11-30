import { Injectable } from '@nestjs/common';
import { type QueueName, type StageJobPayload, stageJobPayloadSchema } from '@qa/core';
import { type Job, UnrecoverableError } from 'bullmq';
import type { QueueHandler } from '../../worker/queue-handler.js';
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

/** Stands in for module queues whose engine is not built yet, so runs complete end-to-end. */
export class PlaceholderModuleHandler implements QueueHandler {
  constructor(
    readonly queue: QueueName,
    private readonly runner: ModuleJobRunner,
  ) {}

  handle(job: Job): Promise<void> {
    return this.runner.run(job, async () => ({
      status: 'SKIPPED',
      result: { reason: 'NOT_IMPLEMENTED', message: 'This check arrives in a later phase' },
    }));
  }
}
