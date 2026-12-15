import { z } from 'zod';
import { ALL_QUEUES, type QueueName } from './queues.js';
import { paginationQuerySchema } from './schemas.js';

/** One job queue as the platform's operators see it (P13-05). */
export interface QueueStatusDto {
  name: QueueName;
  waiting: number;
  active: number;
  /** Planned for later: retries, schedules, batched work. */
  delayed: number;
  /** Failed for good; kept for a week. */
  failed: number;
  /** Finished within the last day (the latest 5,000 at most). */
  completed: number;
  oldestWaitingAt: string | null;
  /** Worker processes taking jobs from it right now. */
  workers: number;
}

export interface FailedJobDto {
  id: string;
  queue: QueueName;
  name: string;
  failedAt: string | null;
  attempts: number;
  reason: string;
  /** “Store · Workspace”, when the job was about one. */
  store: string | null;
  testRunId: string | null;
}

export const queueParamSchema = z.enum(ALL_QUEUES as [QueueName, ...QueueName[]]);
/** BullMQ job ids: ours are words joined by `__` or numbers. */
export const jobIdParamSchema = z.string().min(1).max(200);
export const failedJobsQuerySchema = paginationQuerySchema;
export type FailedJobsQuery = z.infer<typeof failedJobsQuerySchema>;

/** An unexpected error in the web app, as the browser saw it. */
export const clientErrorSchema = z.object({
  name: z.string().max(100),
  message: z.string().max(1_000),
  stack: z.string().max(8_000).optional(),
  /** The page's path, without its query. */
  path: z.string().max(500),
});
export type ClientErrorInput = z.infer<typeof clientErrorSchema>;
