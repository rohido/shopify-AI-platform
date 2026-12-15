import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type { QueueName } from '@qa/core';
import { type ConnectionOptions, FlowProducer, Queue } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';

/** Default retention so Valkey memory stays bounded (failed jobs kept longer for debugging). */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 5_000 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;

export function bullConnection(config: AppConfig): ConnectionOptions {
  // Workers use blocking commands; BullMQ requires maxRetriesPerRequest: null for them.
  return { url: config.redisUrl, maxRetriesPerRequest: null };
}

/** Lazily created BullMQ producers shared by the API and workers. */
@Injectable()
export class QueueService implements OnApplicationShutdown {
  private readonly queues = new Map<QueueName, Queue>();
  private flowProducer: FlowProducer | undefined;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get(name: QueueName): Queue {
    let queue = this.queues.get(name);
    if (!queue) {
      queue = new Queue(name, {
        connection: bullConnection(this.config),
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      });
      this.queues.set(name, queue);
    }
    return queue;
  }

  /** Workers on a queue of this platform: Valkey lists the clients of all its databases together. */
  async workersOn(name: QueueName): Promise<number> {
    const database = new URL(this.config.redisUrl).pathname.slice(1) || '0';
    const workers = await this.get(name).getWorkers();
    return workers.filter(({ db }) => db === database).length;
  }

  flows(): FlowProducer {
    this.flowProducer ??= new FlowProducer({ connection: bullConnection(this.config) });
    return this.flowProducer;
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
    await this.flowProducer?.close();
  }
}
