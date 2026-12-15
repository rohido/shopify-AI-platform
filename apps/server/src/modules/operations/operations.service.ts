import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ALL_QUEUES,
  type FailedJobDto,
  type FailedJobsQuery,
  type Paginated,
  type QueueName,
  type QueueStatusDto,
} from '@qa/core';
import type { Job } from 'bullmq';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { redactPrivate } from '../../common/privacy/redaction.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';

const MAX_REASON = 500;

const iso = (time: number | undefined): string | null =>
  time ? new Date(time).toISOString() : null;

/** The ids a job's payload names; the rest of the payload isn't shown. */
function refsOf(job: Job): { testRunId: string | null; projectId: string | null } {
  const data: unknown = job.data;
  const read = (key: string): string | null => {
    const value =
      typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : null;
    return typeof value === 'string' ? value : null;
  };
  return { testRunId: read('testRunId'), projectId: read('projectId') };
}

/** The platform's queues for whoever operates it (P13-05): load, failed jobs, and another try. */
@Injectable()
export class OperationsService {
  constructor(
    private readonly queues: QueueService,
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

  queuesNow(): Promise<QueueStatusDto[]> {
    return Promise.all(ALL_QUEUES.map((name) => this.status(name)));
  }

  private async status(name: QueueName): Promise<QueueStatusDto> {
    const queue = this.queues.get(name);
    const [counts, [oldest], workers] = await Promise.all([
      queue.getJobCounts('waiting', 'prioritized', 'active', 'delayed', 'failed', 'completed'),
      queue.getWaiting(0, 0),
      this.queues.workersOn(name),
    ]);
    const count = (type: string) => counts[type] ?? 0;
    return {
      name,
      waiting: count('waiting') + count('prioritized'),
      active: count('active'),
      delayed: count('delayed'),
      failed: count('failed'),
      completed: count('completed'),
      oldestWaitingAt: iso(oldest?.timestamp),
      workers,
    };
  }

  /** Jobs that failed for good, the latest first; the queue keeps them for a week. */
  async failed(queue: QueueName, query: FailedJobsQuery): Promise<Paginated<FailedJobDto>> {
    const source = this.queues.get(queue);
    const start = (query.page - 1) * query.pageSize;
    const [jobs, { failed = 0 }] = await Promise.all([
      source.getFailed(start, start + query.pageSize - 1),
      source.getJobCounts('failed'),
    ]);
    const stores = await this.storesOf(jobs);
    return {
      items: jobs.map((job) => {
        const { testRunId, projectId } = refsOf(job);
        return {
          id: String(job.id),
          queue,
          name: job.name,
          failedAt: iso(job.finishedOn),
          attempts: job.attemptsMade,
          reason: redactPrivate(job.failedReason ?? '').text.slice(0, MAX_REASON),
          store: stores.get(testRunId ?? '') ?? stores.get(projectId ?? '') ?? null,
          testRunId,
        };
      }),
      total: failed,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Puts a failed job back in its queue, with its attempts counted from zero. */
  async retry(userId: string, queue: QueueName, jobId: string): Promise<void> {
    const job = await this.failedJob(queue, jobId);
    await job.retry('failed', { resetAttemptsMade: true });
    await this.record('operations.job_retried', userId, queue, job);
  }

  async discard(userId: string, queue: QueueName, jobId: string): Promise<void> {
    const job = await this.failedJob(queue, jobId);
    await job.remove();
    await this.record('operations.job_discarded', userId, queue, job);
  }

  private async failedJob(queue: QueueName, jobId: string): Promise<Job> {
    const job = await this.queues.get(queue).getJob(jobId);
    if (!job) {
      throw AppError.notFound('Job');
    }
    if (!(await job.isFailed())) {
      throw new AppError(HttpStatus.CONFLICT, 'CONFLICT', 'This job isn’t failed any more');
    }
    return job as Job;
  }

  private record(
    action: 'operations.job_retried' | 'operations.job_discarded',
    actorUserId: string,
    queue: QueueName,
    job: Job,
  ): Promise<void> {
    return this.auditLog.record({
      action,
      actorUserId,
      resourceType: 'job',
      resourceId: String(job.id),
      metadata: { queue, name: job.name },
    });
  }

  /** “Store · Workspace” by audit id and by project id. */
  private async storesOf(jobs: readonly Job[]): Promise<Map<string, string>> {
    const refs = jobs.map(refsOf);
    const ids = (key: 'testRunId' | 'projectId') =>
      refs.flatMap((ref) => (ref[key] ? [ref[key]] : []));
    const select = { name: true, organization: { select: { name: true } } } as const;
    const [runs, projects] = await Promise.all([
      this.prisma.testRun.findMany({
        where: { id: { in: ids('testRunId') } },
        select: { id: true, project: { select } },
      }),
      this.prisma.project.findMany({
        where: { id: { in: ids('projectId') } },
        select: { id: true, ...select },
      }),
    ]);
    const label = (project: { name: string; organization: { name: string } }) =>
      `${project.name} · ${project.organization.name}`;
    return new Map([
      ...runs.map(({ id, project }) => [id, label(project)] as const),
      ...projects.map((project) => [project.id, label(project)] as const),
    ]);
  }
}
