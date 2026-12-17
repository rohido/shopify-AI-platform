import { Injectable } from '@nestjs/common';
import {
  ACTIVE_SCAN_CONSENT,
  type CreatedResponse,
  type CreateTestRunInput,
  hasRole,
  isTerminalRunStatus,
  type ListTestRunsQuery,
  OUTBOX_EVENTS,
  type Paginated,
  type RunTrigger,
  resolveAuditConfiguration,
  type SecurityScanLevel,
  scanLevelAllows,
  TERMINAL_RUN_STATUSES,
  type TestRunDetailDto,
  type TestRunDto,
  type TestRunStatus,
} from '@qa/core';
import { overallScore } from '@qa/engine';
import { AppError } from '../../common/errors/app-error.js';
import { pages } from '../../common/http/csv.js';
import type { OrgContext, RequestMeta } from '../../common/http/request-context.js';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { PlansService, planLimit } from '../plans/plans.service.js';
import { UsageService, withinPlan } from '../plans/usage.service.js';
import { parseStoredConfiguration } from '../projects/project.mapper.js';
import { RunProgressService } from '../run-progress/run-progress.service.js';
import { decideScanLevel } from './security-scan-level.js';
import {
  testJobSelect,
  testRunSelect,
  toTestRunDetailDto,
  toTestRunDto,
} from './test-run.mapper.js';

const RETRYABLE: readonly TestRunStatus[] = ['FAILED', 'PARTIAL', 'CANCELLED'];

interface RunOptions {
  trigger?: RunTrigger;
  /** Who started it from where, for the audit log. */
  meta?: RequestMeta | null;
  /** A level to inherit rather than the project's default (a retry's own). */
  inheritScanLevel?: SecurityScanLevel;
}

interface LockedProject {
  id: string;
  status: string;
  configuration: unknown;
  verification: string;
}

@Injectable()
export class TestRunsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly progress: RunProgressService,
    private readonly auditLog: AuditLogService,
    private readonly plans: PlansService,
    private readonly usage: UsageService,
  ) {}

  /**
   * Creates a run and its outbox event atomically. The project row is locked so two concurrent
   * requests can't both start a run (one active run per project keeps cost and noise down), in a way that
   * lets others go on naming it in theirs: “FOR UPDATE” would make them wait, and us for them. What
   * the workspace's plan covers (D-073) and the security scan level (D-057) are settled here, once
   * for the whole audit; consent to active tests is recorded with the run.
   */
  async create(
    org: OrgContext,
    actorUserId: string | null,
    projectId: string,
    input: CreateTestRunInput,
    options: RunOptions = {},
  ): Promise<CreatedResponse> {
    const trigger = options.trigger ?? 'MANUAL';
    const run = await this.prisma.$transaction(async (tx) => {
      const [project] = await tx.$queryRaw<LockedProject[]>`
        SELECT id, status::text AS status, configuration,
          verification_status::text AS verification
        FROM projects
        WHERE id = ${projectId}::uuid
          AND organization_id = ${org.organizationId}::uuid
          AND deleted_at IS NULL
        FOR NO KEY UPDATE`;
      if (!project) {
        throw AppError.notFound('Project');
      }
      if (project.status !== 'ACTIVE') {
        throw AppError.conflict('CONFLICT', 'Archived projects cannot be audited');
      }
      const active = await tx.testRun.count({
        where: { projectId, status: { notIn: [...TERMINAL_RUN_STATUSES] } },
      });
      if (active > 0) {
        throw AppError.conflict(
          'RUN_ALREADY_ACTIVE',
          'An audit is already running for this project',
        );
      }
      const plan = await this.plans.planOf(org.organizationId, tx);
      this.plans.assertModules(plan, input.modules);
      const requested = input.configuration.securityScanLevel;
      if (requested && !scanLevelAllows(plan.securityScanLevel, requested)) {
        throw planLimit(
          `Your ${plan.name} plan doesn’t include this security scan level. Choose a lower one, or move to a bigger plan.`,
        );
      }
      await this.usage.assertCanAudit(tx, org.organizationId, plan, projectId);
      const configuration = withinPlan(
        resolveAuditConfiguration(
          parseStoredConfiguration(project.configuration),
          input.configuration,
        ),
        plan,
      );
      const scan = decideScanLevel({
        requested,
        inherited: options.inheritScanLevel ?? configuration.securityScanLevel,
        covered: plan.securityScanLevel,
        verified: project.verification === 'VERIFIED',
        canAuthorize: actorUserId !== null && hasRole(org.role, 'ADMIN'),
        consent: input.activeScanConsent,
        trigger,
      });
      if ('refused' in scan) {
        throw AppError.validation(
          [{ path: 'configuration.securityScanLevel', message: scan.refused }],
          scan.refused,
        );
      }
      const created = await tx.testRun.create({
        data: {
          organizationId: org.organizationId,
          projectId,
          trigger,
          triggeredById: actorUserId,
          modules: input.modules,
          configuration: toJsonObject({ ...configuration, securityScanLevel: scan.level }),
        },
        select: { id: true },
      });
      if (scan.level === 'AUTHORIZED_ACTIVE') {
        // In the same transaction: no active test runs without its consent on record.
        await this.auditLog.recordIn(tx, {
          action: 'security.active_scan_authorized',
          organizationId: org.organizationId,
          actorUserId,
          resourceType: 'test_run',
          resourceId: created.id,
          metadata: { projectId, consent: ACTIVE_SCAN_CONSENT },
          ipAddress: options.meta?.ipAddress ?? null,
        });
      }
      await this.outbox.enqueue(tx, OUTBOX_EVENTS.testRunRequested, { testRunId: created.id });
      return created;
    });
    await this.auditLog.record({
      action: 'test_run.created',
      organizationId: org.organizationId,
      actorUserId,
      resourceType: 'test_run',
      resourceId: run.id,
      metadata: { projectId, modules: input.modules, trigger },
    });
    return { id: run.id };
  }

  /** Every audit of a project as CSV rows (P6-04). */
  async exportRows(organizationId: string, projectId: string): Promise<AsyncIterable<unknown[]>> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!project) {
      throw AppError.notFound('Project');
    }
    const prisma = this.prisma;
    async function* rows() {
      const source = pages((afterId, take) =>
        prisma.testRun.findMany({
          where: { projectId },
          orderBy: { id: 'asc' },
          take,
          ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
          select: {
            id: true,
            status: true,
            modules: true,
            createdAt: true,
            startedAt: true,
            completedAt: true,
            summaries: { select: { module: true, score: true } },
            trigger: true,
            triggeredBy: { select: { email: true } },
          },
        }),
      );
      for await (const run of source) {
        const score = (module: string) =>
          run.summaries.find((summary) => summary.module === module)?.score ?? null;
        yield [
          run.id,
          run.createdAt,
          run.status,
          run.modules.join(' '),
          overallScore(run.summaries.map((summary) => summary.score)),
          score('SEO'),
          score('SECURITY'),
          score('CONTENT'),
          score('UI'),
          score('UX'),
          run.startedAt,
          run.completedAt,
          run.trigger === 'SCHEDULE' ? 'schedule' : (run.triggeredBy?.email ?? ''),
        ];
      }
    }
    return rows();
  }

  async list(organizationId: string, query: ListTestRunsQuery): Promise<Paginated<TestRunDto>> {
    const where = {
      organizationId,
      ...(query.projectId ? { projectId: query.projectId } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.testRun.count({ where }),
      this.prisma.testRun.findMany({
        where,
        select: testRunSelect,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return { items: rows.map(toTestRunDto), total, page: query.page, pageSize: query.pageSize };
  }

  async get(organizationId: string, testRunId: string): Promise<TestRunDetailDto> {
    const row = await this.prisma.testRun.findFirst({
      where: { id: testRunId, organizationId },
      select: testRunSelect,
    });
    if (!row) {
      throw AppError.notFound('Audit');
    }
    const jobs = await this.prisma.testJob.findMany({
      where: { testRunId },
      select: testJobSelect,
      orderBy: { createdAt: 'asc' },
    });
    return toTestRunDetailDto(row, jobs);
  }

  /** Throws NOT_FOUND unless the run belongs to the organization. */
  async assertAccess(organizationId: string, testRunId: string): Promise<void> {
    const exists = await this.prisma.testRun.count({ where: { id: testRunId, organizationId } });
    if (exists === 0) {
      throw AppError.notFound('Audit');
    }
  }

  async cancel(org: OrgContext, actorUserId: string, testRunId: string): Promise<TestRunDetailDto> {
    const run = await this.prisma.testRun.findFirst({
      where: { id: testRunId, organizationId: org.organizationId },
      select: { status: true },
    });
    if (!run) {
      throw AppError.notFound('Audit');
    }
    if (
      isTerminalRunStatus(run.status) ||
      !(await this.stop(org.organizationId, testRunId, actorUserId))
    ) {
      throw AppError.conflict('RUN_NOT_CANCELLABLE', 'This audit has already finished');
    }
    return this.get(org.organizationId, testRunId);
  }

  /** Ends an audit where it stands; false when it finished on its own in between. */
  private async stop(
    organizationId: string,
    testRunId: string,
    actorUserId: string | null,
  ): Promise<boolean> {
    const now = new Date();
    const stopped = await this.prisma.$transaction(async (tx) => {
      // Guarded: an audit that finished meanwhile stays finished, and is metered once.
      const { count } = await tx.testRun.updateMany({
        where: { id: testRunId, status: { notIn: [...TERMINAL_RUN_STATUSES] } },
        data: { status: 'CANCELLED', cancelledAt: now, completedAt: now },
      });
      if (count === 0) {
        return false;
      }
      await tx.testJob.updateMany({
        where: { testRunId, status: { in: ['PENDING', 'RUNNING'] } },
        data: { status: 'CANCELLED', completedAt: now },
      });
      await this.usage.recordAudit(tx, testRunId, now);
      return true;
    });
    if (stopped) {
      await this.progress.publish(testRunId);
      await this.auditLog.record({
        action: 'test_run.cancelled',
        organizationId,
        actorUserId,
        resourceType: 'test_run',
        resourceId: testRunId,
      });
    }
    return stopped;
  }

  /**
   * Ends audits that began long ago and never finished: their jobs got lost, for example with a
   * restored backup. One like that blocks every further audit of its store.
   */
  async stopAbandoned(startedBefore: Date): Promise<number> {
    const abandoned = await this.prisma.testRun.findMany({
      where: {
        createdAt: { lt: startedBefore },
        status: { notIn: [...TERMINAL_RUN_STATUSES] },
      },
      select: { id: true, organizationId: true },
    });
    for (const { id, organizationId } of abandoned) {
      await this.stop(organizationId, id, null);
    }
    return abandoned.length;
  }

  /** Stops every audit still going in the workspace, or in one of its projects. */
  async cancelRunning(org: OrgContext, actorUserId: string, projectId?: string): Promise<void> {
    const running = await this.prisma.testRun.findMany({
      where: {
        organizationId: org.organizationId,
        ...(projectId ? { projectId } : {}),
        status: { notIn: [...TERMINAL_RUN_STATUSES] },
      },
      select: { id: true },
    });
    for (const { id } of running) {
      await this.stop(org.organizationId, id, actorUserId);
    }
  }

  /**
   * Starts a fresh run with the same modules and configuration as a finished one. Its scan level
   * is asked for again, except active tests: consent covered that one audit, so the retry inherits
   * the level and runs at the highest one allowed without consent (D-057).
   */
  async retry(org: OrgContext, actorUserId: string, testRunId: string): Promise<CreatedResponse> {
    const source = await this.prisma.testRun.findFirst({
      where: { id: testRunId, organizationId: org.organizationId },
      select: { projectId: true, status: true, modules: true, configuration: true },
    });
    if (!source) {
      throw AppError.notFound('Audit');
    }
    if (!RETRYABLE.includes(source.status)) {
      throw AppError.conflict(
        'RUN_NOT_RETRYABLE',
        'Only failed, partial or cancelled audits can be retried',
      );
    }
    const { securityScanLevel, ...configuration } = parseStoredConfiguration(source.configuration);
    const active = securityScanLevel === 'AUTHORIZED_ACTIVE';
    return this.create(
      org,
      actorUserId,
      source.projectId,
      {
        modules: source.modules,
        configuration: { ...configuration, ...(active ? {} : { securityScanLevel }) },
        activeScanConsent: false,
      },
      active ? { inheritScanLevel: securityScanLevel } : {},
    );
  }
}
