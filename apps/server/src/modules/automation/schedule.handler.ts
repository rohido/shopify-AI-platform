import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { QUEUES, scheduleJobPayloadSchema } from '@qa/core';
import type { Job } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { QueueService } from '../../common/queue/queue.service.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { TestRunsService } from '../test-runs/test-runs.service.js';
import { cronOf, schedulerId, startTimer } from './schedule-timer.js';

/**
 * Fires a scheduled audit (P6-05): creates the run exactly like a member would (outbox, one
 * active run per project). Schedules of archived or deleted projects remove themselves.
 */
@Injectable()
export class ScheduleHandler implements QueueHandler, OnApplicationBootstrap {
  readonly queue = QUEUES.schedules;
  private readonly logger = new Logger(ScheduleHandler.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly testRuns: TestRunsService,
  ) {}

  /**
   * The database knows the schedules, Valkey holds their timers. After a restored backup, or on a
   * new server, the two don't match: without this, scheduled audits would stop without a word.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.workerQueues.includes(this.queue)) {
      return;
    }
    const queue = this.queues.get(this.queue);
    const [schedules, timers] = await Promise.all([
      this.prisma.auditSchedule.findMany({ where: { enabled: true } }),
      queue.getJobSchedulers(),
    ]);
    const wanted = new Map(schedules.map((each) => [schedulerId(each.projectId), each]));
    for (const { key } of timers.filter((timer) => !wanted.has(timer.key))) {
      await queue.removeJobScheduler(key);
    }
    const running = new Map(timers.map(({ key, pattern }) => [key, pattern]));
    const missing = [...wanted].filter(([id, schedule]) => running.get(id) !== cronOf(schedule));
    for (const [, schedule] of missing) {
      await startTimer(queue, schedule.projectId, schedule);
    }
    if (missing.length > 0) {
      this.logger.log({ schedules: missing.length }, 'Timers of scheduled audits set again');
    }
  }

  async handle(job: Job): Promise<void> {
    const { projectId } = scheduleJobPayloadSchema.parse(job.data);
    const schedule = await this.prisma.auditSchedule.findUnique({
      where: { projectId },
      select: {
        organizationId: true,
        modules: true,
        enabled: true,
        project: {
          select: { status: true, deletedAt: true, organization: { select: { status: true } } },
        },
      },
    });
    if (!schedule?.enabled) {
      await this.queues.get(QUEUES.schedules).removeJobScheduler(schedulerId(projectId));
      return;
    }
    const { project } = schedule;
    if (
      project.deletedAt ||
      project.status !== 'ACTIVE' ||
      project.organization.status !== 'ACTIVE'
    ) {
      // Archived or deleted: no audit, but the schedule goes on when the project comes back.
      return;
    }
    try {
      const run = await this.testRuns.create(
        { organizationId: schedule.organizationId, role: 'OWNER' },
        null,
        projectId,
        // Scheduled audits inherit the project's scan level; they never reach active tests.
        { modules: schedule.modules, configuration: {}, activeScanConsent: false },
        { trigger: 'SCHEDULE' },
      );
      await this.prisma.auditSchedule.update({
        where: { projectId },
        data: { lastRunAt: new Date(), lastRunId: run.id, lastError: null },
      });
    } catch (error) {
      // Neither is a failure worth retrying: the next slot runs, or the plan has room again.
      const skipped =
        error instanceof AppError && error.errorCode === 'RUN_ALREADY_ACTIVE'
          ? 'an audit was already running'
          : error instanceof AppError && error.errorCode === 'PLAN_LIMIT'
            ? error.message
            : null;
      if (skipped !== null) {
        await this.prisma.auditSchedule.update({
          where: { projectId },
          data: { lastRunAt: new Date(), lastError: `Skipped: ${skipped}`.slice(0, 300) },
        });
        return;
      }
      this.logger.warn({ err: error, projectId }, 'Scheduled audit failed to start');
      await this.prisma.auditSchedule.update({
        where: { projectId },
        data: {
          lastError: error instanceof Error ? error.message.slice(0, 300) : 'Failed to start',
        },
      });
      throw error;
    }
  }
}
