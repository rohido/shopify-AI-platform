import type { QueueName } from '@qa/core';
import type { Job } from 'bullmq';

/** One processor per queue. Handlers must be idempotent: BullMQ retries and outbox redelivery happen. */
export interface QueueHandler {
  readonly queue: QueueName;
  handle(job: Job): Promise<unknown>;
}

/** Multi-provider token: every real handler registered in the worker module. */
export const QUEUE_HANDLERS = Symbol('QUEUE_HANDLERS');
