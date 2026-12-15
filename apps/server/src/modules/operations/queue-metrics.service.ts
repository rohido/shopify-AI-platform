import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ALL_QUEUES, QUEUES } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { LOG_QUEUE_METRICS } from './log-messages.js';

const EVERY_MS = 60_000;

/**
 * One log line a minute with the load of all queues, from the worker that does the platform's
 * housekeeping (P13-05). Monitoring reads its figures (infra/terraform/modules/monitoring), and the
 * line staying away means no worker is running.
 */
@Injectable()
export class QueueMetricsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(QueueMetricsService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly queues: QueueService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.workerQueues.includes(QUEUES.maintenance)) {
      this.timer = setInterval(() => void this.report(), EVERY_MS);
      void this.report();
    }
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  private async report(): Promise<void> {
    try {
      this.logger.log({ metrics: await this.measure() }, LOG_QUEUE_METRICS);
    } catch (error) {
      this.logger.warn({ err: error }, 'Queue metrics could not be read');
    }
  }

  /** Jobs waiting and running, and how long the oldest waiting one has been there. */
  async measure(now = Date.now()) {
    const all = await Promise.all(
      ALL_QUEUES.map(async (name) => {
        const queue = this.queues.get(name);
        const [counts, [oldest]] = await Promise.all([
          queue.getJobCounts('waiting', 'prioritized', 'active'),
          queue.getWaiting(0, 0),
        ]);
        return {
          waiting: (counts.waiting ?? 0) + (counts.prioritized ?? 0),
          active: counts.active ?? 0,
          oldestMs: oldest ? now - oldest.timestamp : 0,
        };
      }),
    );
    const sum = (pick: (queue: (typeof all)[number]) => number) =>
      all.reduce((total, queue) => total + pick(queue), 0);
    return {
      waiting: sum((queue) => queue.waiting),
      active: sum((queue) => queue.active),
      oldestWaitSeconds: Math.round(Math.max(0, ...all.map(({ oldestMs }) => oldestMs)) / 1000),
    };
  }
}
