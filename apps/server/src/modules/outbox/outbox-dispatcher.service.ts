import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ORCHESTRATOR_JOBS, OUTBOX_EVENTS, QUEUES, runJobPayloadSchema } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { QueueService } from '../../common/queue/queue.service.js';

const BATCH_SIZE = 50;
const IDLE_DELAY_MS = 500;
const MAX_ATTEMPTS = 10;

interface PendingEvent {
  id: string;
  type: string;
  payload: unknown;
  attempts: number;
}

/**
 * Moves committed outbox rows into BullMQ. Rows are claimed with FOR UPDATE SKIP LOCKED, so any
 * number of worker processes can run it; BullMQ job ids derived from the row id make redelivery
 * harmless.
 */
@Injectable()
export class OutboxDispatcher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OutboxDispatcher.name);
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<unknown> | undefined;
  private stopped = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.workerQueues.includes(QUEUES.orchestrator)) {
      this.schedule(0);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.inFlight;
  }

  /** Dispatches one batch; returns how many rows were claimed. Exposed for tests. */
  dispatchBatch(): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const events = await tx.$queryRaw<PendingEvent[]>`
        SELECT id, type, payload, attempts
        FROM outbox_events
        WHERE status = 'PENDING' AND available_at <= now()
        ORDER BY created_at
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED`;
      for (const event of events) {
        try {
          await this.deliver(event);
          await tx.outboxEvent.update({
            where: { id: event.id },
            data: { status: 'DISPATCHED', dispatchedAt: new Date(), attempts: { increment: 1 } },
          });
        } catch (error) {
          const attempts = event.attempts + 1;
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn({ eventId: event.id, attempts, err: error }, 'Outbox delivery failed');
          await tx.outboxEvent.update({
            where: { id: event.id },
            data: {
              attempts,
              lastError: message.slice(0, 2000),
              status: attempts >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING',
              availableAt: new Date(Date.now() + 2 ** attempts * 1000),
            },
          });
        }
      }
      return events.length;
    });
  }

  private async deliver(event: PendingEvent): Promise<void> {
    switch (event.type) {
      case OUTBOX_EVENTS.testRunRequested: {
        const payload = runJobPayloadSchema.parse(event.payload);
        await this.queues
          .get(QUEUES.orchestrator)
          .add(ORCHESTRATOR_JOBS.start, payload, { jobId: `outbox__${event.id}` });
        return;
      }
      case OUTBOX_EVENTS.testRunFinished: {
        const { testRunId } = runJobPayloadSchema.parse(event.payload);
        await this.queues.get(QUEUES.notifications).add(
          'audit.finished',
          { testRunId },
          {
            jobId: `notify__${testRunId}`,
            attempts: 3,
            backoff: { type: 'exponential', delay: 10_000 },
            removeOnComplete: true,
          },
        );
        return;
      }
      case OUTBOX_EVENTS.aiSummaryRequested: {
        const { testRunId } = runJobPayloadSchema.parse(event.payload);
        await this.queues.get(QUEUES.aiSummary).add(
          'ai.summary',
          { testRunId },
          {
            jobId: `ai-summary__${testRunId}`,
            attempts: 2,
            backoff: { type: 'exponential', delay: 10_000 },
            removeOnComplete: true,
          },
        );
        return;
      }
      default:
        throw new Error(`Unknown outbox event type "${event.type}"`);
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(() => {
      const batch = this.dispatchBatch();
      this.inFlight = batch;
      batch.then(
        (count) => this.schedule(count === BATCH_SIZE ? 0 : IDLE_DELAY_MS),
        (error: unknown) => {
          this.logger.error({ err: error }, 'Outbox dispatch loop error');
          this.schedule(IDLE_DELAY_MS * 4);
        },
      );
    }, delayMs);
  }
}
