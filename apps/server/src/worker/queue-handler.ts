import type { QueueName } from '@qa/core';
import type { Job } from 'bullmq';

/** One processor per queue. Handlers must be idempotent: BullMQ retries and outbox redelivery happen. */
export interface QueueHandler {
  readonly queue: QueueName;
  /** `token` proves to BullMQ that the job is ours while it runs, e.g. to put it off. */
  handle(job: Job, token?: string): Promise<unknown>;
}

/** Multi-provider token: every real handler registered in the worker module. */
export const QUEUE_HANDLERS = Symbol('QUEUE_HANDLERS');
