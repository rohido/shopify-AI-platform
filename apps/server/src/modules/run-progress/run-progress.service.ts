import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import {
  type CrawlProgress,
  DISCOVERY_JOB_TYPE,
  isTerminalRunStatus,
  type JobCounts,
  type RunProgressEvent,
  runProgressChannel,
  type TestJobStatus,
} from '@qa/core';
import type { Redis } from 'ioredis';
import { Observable } from 'rxjs';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { RedisService } from '../../common/redis/redis.module.js';

type Listener = (event: RunProgressEvent) => void;

/** Reads `{ crawl: { discovered, crawled, failed, robotsBlocked } }` from the discovery job result. */
function crawlProgressOf(result: unknown): CrawlProgress | null {
  if (typeof result !== 'object' || result === null || !('crawl' in result)) {
    return null;
  }
  const crawl = (result as { crawl: unknown }).crawl;
  if (typeof crawl !== 'object' || crawl === null) {
    return null;
  }
  const value = (key: string) => {
    const raw = (crawl as Record<string, unknown>)[key];
    return typeof raw === 'number' ? raw : 0;
  };
  return {
    discovered: value('discovered'),
    crawled: value('crawled'),
    failed: value('failed'),
    robotsBlocked: value('robotsBlocked'),
  };
}

const COUNT_KEYS: Record<TestJobStatus, keyof Omit<JobCounts, 'total'>> = {
  PENDING: 'pending',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  CANCELLED: 'cancelled',
};

/**
 * Live run progress. The database is the source of truth: publishers recompute a snapshot and
 * broadcast it over Valkey pub/sub; API instances relay it to browsers via SSE.
 */
@Injectable()
export class RunProgressService implements OnApplicationShutdown {
  private readonly logger = new Logger(RunProgressService.name);
  private readonly listeners = new Map<string, Set<Listener>>();
  private subscriber: Redis | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async snapshot(testRunId: string): Promise<RunProgressEvent | null> {
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: { status: true },
    });
    if (!run) {
      return null;
    }
    const groups = await this.prisma.testJob.groupBy({
      by: ['status'],
      where: { testRunId },
      _count: { _all: true },
    });
    const jobs: JobCounts = {
      total: 0,
      pending: 0,
      running: 0,
      completed: 0,
      failed: 0,
      skipped: 0,
      cancelled: 0,
    };
    for (const group of groups) {
      jobs[COUNT_KEYS[group.status]] = group._count._all;
      jobs.total += group._count._all;
    }
    const finished = jobs.completed + jobs.failed + jobs.skipped + jobs.cancelled;
    const percent = isTerminalRunStatus(run.status)
      ? 100
      : jobs.total === 0
        ? 0
        : Math.round((finished / jobs.total) * 100);
    const discovery = await this.prisma.testJob.findUnique({
      where: { testRunId_jobType: { testRunId, jobType: DISCOVERY_JOB_TYPE } },
      select: { result: true },
    });
    return {
      testRunId,
      status: run.status,
      jobs,
      percent,
      crawl: crawlProgressOf(discovery?.result),
      at: new Date().toISOString(),
    };
  }

  /** Recomputes and broadcasts the current state of a run. Never throws (progress is best-effort). */
  async publish(testRunId: string): Promise<void> {
    try {
      const event = await this.snapshot(testRunId);
      if (event) {
        await this.redis.client.publish(runProgressChannel(testRunId), JSON.stringify(event));
      }
    } catch (error) {
      this.logger.warn({ err: error, testRunId }, 'Failed to publish run progress');
    }
  }

  /** Hot stream of progress events for one run; shares a single subscriber connection. */
  stream(testRunId: string): Observable<RunProgressEvent> {
    return new Observable<RunProgressEvent>((subscriber) => {
      const channel = runProgressChannel(testRunId);
      const listener: Listener = (event) => subscriber.next(event);
      const set = this.listeners.get(channel) ?? new Set<Listener>();
      const firstListener = set.size === 0;
      set.add(listener);
      this.listeners.set(channel, set);
      if (firstListener) {
        this.getSubscriber()
          .subscribe(channel)
          .catch((error: unknown) => subscriber.error(error));
      }
      return () => {
        set.delete(listener);
        if (set.size === 0) {
          this.listeners.delete(channel);
          this.subscriber?.unsubscribe(channel).catch(() => undefined);
        }
      };
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.subscriber?.quit();
  }

  private getSubscriber(): Redis {
    if (!this.subscriber) {
      this.subscriber = this.redis.duplicate();
      this.subscriber.on('message', (channel: string, message: string) => {
        const set = this.listeners.get(channel);
        if (!set) {
          return;
        }
        let event: RunProgressEvent;
        try {
          event = JSON.parse(message) as RunProgressEvent;
        } catch {
          return;
        }
        for (const listener of set) {
          listener(event);
        }
      });
    }
    return this.subscriber;
  }
}
