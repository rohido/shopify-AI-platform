import { Injectable } from '@nestjs/common';
import {
  type AuditScheduleDto,
  type AuditScheduleInput,
  type NotificationSettingsDto,
  type NotificationSettingsInput,
  QUEUES,
} from '@qa/core';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { QueueService } from '../../common/queue/queue.service.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { PlansService } from '../plans/plans.service.js';

export const SCHEDULE_JOB = 'schedule.fire';
export const schedulerId = (projectId: string) => `schedule__${projectId}`;

/** Cron pattern (UTC) of a schedule: weekly on a weekday or monthly on a day, at a full hour. */
export function cronOf(schedule: {
  frequency: 'WEEKLY' | 'MONTHLY';
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  hourUtc: number;
}): string {
  return schedule.frequency === 'WEEKLY'
    ? `0 ${schedule.hourUtc} * * ${schedule.dayOfWeek ?? 1}`
    : `0 ${schedule.hourUtc} ${schedule.dayOfMonth ?? 1} * *`;
}

/**
 * Scheduled audits and audit emails per project (P6-05). Schedules are mirrored into BullMQ job
 * schedulers, so a worker fires them even when nobody is signed in.
 */
@Injectable()
export class AutomationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
    private readonly auditLog: AuditLogService,
    private readonly plans: PlansService,
  ) {}

  async schedule(organizationId: string, projectId: string): Promise<AuditScheduleDto | null> {
    await this.project(organizationId, projectId);
    const row = await this.prisma.auditSchedule.findUnique({ where: { projectId } });
    if (!row) {
      return null;
    }
    const scheduler = row.enabled
      ? await this.queues.get(QUEUES.schedules).getJobScheduler(schedulerId(projectId))
      : undefined;
    return {
      frequency: row.frequency,
      dayOfWeek: row.dayOfWeek,
      dayOfMonth: row.dayOfMonth,
      hourUtc: row.hourUtc,
      modules: row.modules,
      enabled: row.enabled,
      nextRunAt: scheduler?.next ? new Date(scheduler.next).toISOString() : null,
      lastRunAt: row.lastRunAt?.toISOString() ?? null,
      lastRunId: row.lastRunId,
      lastError: row.lastError,
    };
  }

  async saveSchedule(
    organizationId: string,
    actorUserId: string,
    projectId: string,
    input: AuditScheduleInput,
  ): Promise<AuditScheduleDto> {
    const project = await this.project(organizationId, projectId);
    if (project.status !== 'ACTIVE') {
      throw AppError.conflict('CONFLICT', 'Archived projects cannot be scheduled');
    }
    this.plans.assertModules(await this.plans.planOf(organizationId), input.modules);
    const data = {
      frequency: input.frequency,
      dayOfWeek: input.frequency === 'WEEKLY' ? input.dayOfWeek : null,
      dayOfMonth: input.frequency === 'MONTHLY' ? input.dayOfMonth : null,
      hourUtc: input.hourUtc,
      modules: input.modules,
      enabled: input.enabled,
    };
    await this.prisma.auditSchedule.upsert({
      where: { projectId },
      create: { organizationId, projectId, createdById: actorUserId, ...data },
      update: data,
    });
    const queue = this.queues.get(QUEUES.schedules);
    if (data.enabled) {
      await queue.upsertJobScheduler(
        schedulerId(projectId),
        { pattern: cronOf(data), tz: 'UTC' },
        {
          name: SCHEDULE_JOB,
          data: { projectId },
          opts: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } },
        },
      );
    } else {
      await queue.removeJobScheduler(schedulerId(projectId));
    }
    await this.auditLog.record({
      action: 'schedule.saved',
      organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: projectId,
      metadata: { pattern: cronOf(data), enabled: data.enabled, modules: data.modules },
    });
    const saved = await this.schedule(organizationId, projectId);
    if (!saved) {
      throw AppError.notFound('Schedule');
    }
    return saved;
  }

  async removeSchedule(
    organizationId: string,
    actorUserId: string,
    projectId: string,
  ): Promise<void> {
    await this.project(organizationId, projectId);
    await this.prisma.auditSchedule.deleteMany({ where: { projectId } });
    await this.queues.get(QUEUES.schedules).removeJobScheduler(schedulerId(projectId));
    await this.auditLog.record({
      action: 'schedule.removed',
      organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: projectId,
    });
  }

  async notifications(organizationId: string, projectId: string): Promise<NotificationSettingsDto> {
    await this.project(organizationId, projectId);
    const row = await this.prisma.projectNotification.findUnique({ where: { projectId } });
    return {
      onCompletion: row?.onCompletion ?? false,
      onNewCritical: row?.onNewCritical ?? true,
      emails: row?.emails ?? [],
    };
  }

  async saveNotifications(
    organizationId: string,
    actorUserId: string,
    projectId: string,
    input: NotificationSettingsInput,
  ): Promise<NotificationSettingsDto> {
    await this.project(organizationId, projectId);
    const emails = [...new Set(input.emails)];
    const data = { onCompletion: input.onCompletion, onNewCritical: input.onNewCritical, emails };
    await this.prisma.projectNotification.upsert({
      where: { projectId },
      create: { organizationId, projectId, ...data },
      update: data,
    });
    await this.auditLog.record({
      action: 'notifications.saved',
      organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: projectId,
      // Recipient count only: addresses stay out of the audit log.
      metadata: {
        onCompletion: data.onCompletion,
        onNewCritical: data.onNewCritical,
        recipients: emails.length,
      },
    });
    return data;
  }

  private async project(organizationId: string, projectId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { status: true },
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
    return project;
  }
}
