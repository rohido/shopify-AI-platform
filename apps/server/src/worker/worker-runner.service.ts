import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { MODULE_QUEUES, type QueueName } from '@qa/core';
import { Worker } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../common/config/app-config.js';
import { bullConnection } from '../common/queue/queue.service.js';
import {
  ModuleJobRunner,
  PlaceholderModuleHandler,
} from '../modules/orchestrator/module-job.runner.js';
import { QUEUE_HANDLERS, type QueueHandler } from './queue-handler.js';

/**
 * Starts one BullMQ Worker per queue listed in WORKER_QUEUES. The same image can run as an
 * all-in-one worker (`*`) or as dedicated pools (e.g. browser-heavy queues on bigger machines).
 */
@Injectable()
export class WorkerRunnerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkerRunnerService.name);
  private readonly workers: Worker[] = [];

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(QUEUE_HANDLERS) private readonly handlers: QueueHandler[],
    private readonly moduleJobs: ModuleJobRunner,
  ) {}

  onApplicationBootstrap(): void {
    const byQueue = new Map(this.handlers.map((handler) => [handler.queue, handler]));
    for (const queue of this.config.workerQueues) {
      const handler = byQueue.get(queue) ?? this.placeholderFor(queue);
      if (!handler) {
        this.logger.debug({ queue }, 'No handler implemented yet; queue not consumed');
        continue;
      }
      const worker = new Worker(queue, (job) => handler.handle(job), {
        connection: bullConnection(this.config),
        concurrency: this.config.workerConcurrency,
      });
      worker.on('failed', (job, error) =>
        this.logger.warn({ queue, jobId: job?.id, err: error }, 'Job failed'),
      );
      worker.on('error', (error) => this.logger.error({ queue, err: error }, 'Worker error'));
      this.workers.push(worker);
    }
    this.logger.log(
      `Consuming ${this.workers.length} queue(s): ${this.workers.map((w) => w.name).join(', ')}`,
    );
  }

  /** Waits for in-flight jobs, then disconnects (graceful shutdown on SIGTERM). */
  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()));
  }

  private placeholderFor(queue: QueueName): QueueHandler | undefined {
    return MODULE_QUEUES.includes(queue)
      ? new PlaceholderModuleHandler(queue, this.moduleJobs)
      : undefined;
  }
}
