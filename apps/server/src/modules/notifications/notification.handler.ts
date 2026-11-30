import { Inject, Injectable } from '@nestjs/common';
import {
  AUDIT_MODULES,
  type NotificationJobPayload,
  notificationJobPayloadSchema,
  QUEUES,
} from '@qa/core';
import { emptySeverityCounts, overallScore } from '@qa/engine';
import type { Job } from 'bullmq';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { MailService, type OutgoingMail } from '../../common/mail/mail.module.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { ComparisonService } from '../history/comparison.service.js';
import { auditCompletedEmail, newCriticalIssuesEmail } from './email-templates.js';

const LABEL: Record<string, string> = {
  SEO: 'SEO',
  SECURITY: 'Security',
  CONTENT: 'Content & store data',
  UI: 'UI',
  UX: 'UX',
};
const NOTIFIED = new Set(['COMPLETED', 'PARTIAL', 'FAILED']);

/**
 * Audit emails (P6-05): a completion summary and/or an alert for new critical issues, to the
 * project's notification list. Queued by the orchestrator when a run finishes.
 */
@Injectable()
export class NotificationHandler implements QueueHandler {
  readonly queue = QUEUES.notifications;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly comparisons: ComparisonService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async handle(job: Pick<Job, 'data' | 'updateData'>): Promise<void> {
    const payload = notificationJobPayloadSchema.parse(job.data);
    const { testRunId } = payload;
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        id: true,
        organizationId: true,
        projectId: true,
        status: true,
        summaries: { select: { module: true, score: true } },
        project: { select: { name: true, deletedAt: true, notification: true } },
      },
    });
    const settings = run?.project.notification;
    if (
      !run ||
      !settings ||
      run.project.deletedAt ||
      !NOTIFIED.has(run.status) ||
      settings.emails.length === 0
    ) {
      return;
    }
    const url = `${this.config.webOrigin}/audits/${run.id}`;
    const sent = new Set(payload.sent);
    const deliver = async (kind: NotificationJobPayload['sent'][number], mail: OutgoingMail) => {
      await this.mail.send(kind, run.organizationId, mail);
      sent.add(kind);
      // Remembered on the job, so a retry after a later failure skips what already went out.
      await job.updateData({ testRunId, sent: [...sent] });
    };
    if (settings.onCompletion && !sent.has('AUDIT_COMPLETED')) {
      const comparison = await this.comparisons
        .compare(run.organizationId, run.id)
        .catch(() => null);
      const counts = emptySeverityCounts();
      const open = await this.prisma.issueOccurrence.groupBy({
        by: ['severity'],
        where: { testRunId: run.id, issue: { findingType: { not: 'INFO' } } },
        _count: { _all: true },
      });
      for (const row of open) {
        counts[row.severity] = row._count._all;
      }
      await deliver('AUDIT_COMPLETED', {
        to: settings.emails,
        ...auditCompletedEmail({
          projectName: run.project.name,
          status: run.status,
          overall: overallScore(run.summaries.map((summary) => summary.score)),
          scores: AUDIT_MODULES.flatMap((module) => {
            const row = run.summaries.find((summary) => summary.module === module);
            return row ? [{ label: LABEL[module] ?? module, score: row.score }] : [];
          }),
          bySeverity: counts,
          newIssues: comparison?.issues.new ?? 0,
          fixedIssues: comparison?.issues.fixed ?? 0,
          url,
        }),
      });
    }
    if (settings.onNewCritical && !sent.has('NEW_CRITICAL_ISSUES')) {
      const where = {
        projectId: run.projectId,
        firstSeenRunId: run.id,
        severity: 'CRITICAL' as const,
        findingType: { not: 'INFO' as const },
      };
      const [total, issues] = await Promise.all([
        this.prisma.issue.count({ where }),
        this.prisma.issue.findMany({ where, select: { title: true, module: true }, take: 10 }),
      ]);
      if (total > 0) {
        await deliver('NEW_CRITICAL_ISSUES', {
          to: settings.emails,
          ...newCriticalIssuesEmail({
            projectName: run.project.name,
            issues: issues.map((issue) => ({
              title: issue.title,
              module: LABEL[issue.module] ?? issue.module,
            })),
            total,
            url,
          }),
        });
      }
    }
  }
}
