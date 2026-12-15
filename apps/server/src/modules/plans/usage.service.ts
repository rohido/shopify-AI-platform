import { Injectable } from '@nestjs/common';
import {
  type AuditConfiguration,
  moduleFactsSchema,
  type Plan,
  type PlanUsageDto,
  TERMINAL_RUN_STATUSES,
  type UsageTotals,
} from '@qa/core';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { monthStartOf, nextMonthOf } from '../../common/time/month.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { howMany, PlansService, planLimit, type WorkspacePlan } from './plans.service.js';

/** Jobs that keep a browser busy; the performance job only when it measured pages itself. */
const BROWSER_JOBS: ReadonlySet<string> = new Set(['ui-audit', 'ux-audit']);
const PERFORMANCE_JOB = 'performance-audit';

interface EndedJob {
  jobType: string;
  startedAt: Date | null;
  completedAt: Date | null;
  result: unknown;
}

function usedBrowser(job: EndedJob): boolean {
  if (job.jobType !== PERFORMANCE_JOB) {
    return BROWSER_JOBS.has(job.jobType);
  }
  const facts = moduleFactsSchema.safeParse((job.result as { facts?: unknown } | null)?.facts);
  return facts.success && facts.data.kind === 'PERFORMANCE' && facts.data.source === 'LOCAL';
}

/** Seconds the jobs of one audit kept a browser busy, up to `now` for those just stopped. */
export function browserSecondsOf(jobs: readonly EndedJob[], now: Date): number {
  const ms = jobs
    .filter(usedBrowser)
    .reduce(
      (total, { startedAt, completedAt }) =>
        startedAt
          ? total + Math.max(0, (completedAt ?? now).getTime() - startedAt.getTime())
          : total,
      0,
    );
  return Math.round(ms / 1000);
}

/** An audit's settings cut to what the plan covers; its modules are checked apart. */
export function withinPlan(configuration: AuditConfiguration, plan: Plan): AuditConfiguration {
  const ai = plan.aiBudgetUsd !== 0;
  return {
    ...configuration,
    maxPages: Math.min(configuration.maxPages, plan.pagesPerAudit ?? configuration.maxPages),
    enableAiAnalysis: configuration.enableAiAnalysis && ai,
    enableAiUxReview: configuration.enableAiUxReview && ai,
    enableFigmaComparison: configuration.enableFigmaComparison && plan.figma,
  };
}

const longDate = new Intl.DateTimeFormat('en', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
const minutes = (seconds: number) => Math.round(seconds / 6) / 10;

/** Usage metering (P13-01, D-073): what audits used, and whether a plan has room for the next. */
@Injectable()
export class UsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlansService,
  ) {}

  /**
   * Meters an audit that just ended, in the transaction that ended it, so each one is counted
   * exactly once. It counts against the plan when at least one module brought a result.
   */
  async recordAudit(
    tx: Prisma.TransactionClient,
    testRunId: string,
    now = new Date(),
  ): Promise<void> {
    const run = await tx.testRun.findUniqueOrThrow({
      where: { id: testRunId },
      select: {
        organizationId: true,
        projectId: true,
        createdAt: true,
        jobs: {
          select: {
            jobType: true,
            module: true,
            status: true,
            startedAt: true,
            completedAt: true,
            result: true,
          },
        },
      },
    });
    await tx.auditUsage.create({
      data: {
        organizationId: run.organizationId,
        projectId: run.projectId,
        testRunId,
        counted: run.jobs.some((job) => job.module !== null && job.status === 'COMPLETED'),
        pages: await tx.pageSnapshot.count({ where: { testRunId } }),
        browserSeconds: browserSecondsOf(run.jobs, now),
        startedAt: run.createdAt,
      },
    });
  }

  /**
   * Throws unless the plan has room for an audit of this store now: the store's own share of the
   * month, and the workspace's (every store's share together), so a store deleted and added again
   * or a project moved to another website doesn't start over. The caller holds the project's row.
   */
  async assertCanAudit(
    tx: Prisma.TransactionClient,
    organizationId: string,
    plan: WorkspacePlan,
    projectId: string,
    now = new Date(),
  ): Promise<void> {
    if (plan.stores !== null) {
      // A workspace that moved to a smaller plan keeps its stores, but picks the ones it audits.
      const stores = await this.plans.storesOf(tx, organizationId);
      if (stores > plan.stores) {
        throw planLimit(
          `Your ${plan.name} plan covers ${howMany(plan.stores, 'store')} and this workspace has ${stores}. Archive the others to go on auditing.`,
        );
      }
    }
    if (plan.auditsPerStore === null) {
      return;
    }
    const month = { organizationId, counted: true, startedAt: { gte: monthStartOf(now) } };
    const next = `The next one can start on ${longDate.format(nextMonthOf(now))}.`;
    const ofStore = await tx.auditUsage.count({ where: { ...month, projectId } });
    if (ofStore >= plan.auditsPerStore) {
      throw planLimit(
        `Your ${plan.name} plan covers ${howMany(plan.auditsPerStore, 'audit')} per store a month, and this store has had ${ofStore === 1 ? 'it' : 'them'}. ${next}`,
      );
    }
    if (plan.stores === null) {
      return;
    }
    const total = plan.stores * plan.auditsPerStore;
    const [used, running] = await Promise.all([
      tx.auditUsage.count({ where: month }),
      tx.testRun.count({
        where: { organizationId, status: { notIn: [...TERMINAL_RUN_STATUSES] } },
      }),
    ]);
    if (used + running >= total) {
      throw planLimit(
        `Your ${plan.name} plan covers ${howMany(total, 'audit')} a month, and this workspace has had ${total === 1 ? 'it' : 'them'}. ${next}`,
      );
    }
  }

  /** The workspace's plan and what it used this month. */
  async overview(organizationId: string, now = new Date()): Promise<PlanUsageDto> {
    const plan = await this.plans.planOf(organizationId);
    const [monthStart, monthEnd] = [monthStartOf(now), nextMonthOf(now)];
    const month = { gte: monthStart, lt: monthEnd };
    const [projects, members, pendingInvitations, groups, ai] = await Promise.all([
      this.prisma.project.findMany({
        where: { organizationId, deletedAt: null, status: 'ACTIVE' },
        select: { id: true, name: true, normalizedDomain: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.organizationMember.count({ where: { organizationId } }),
      this.plans.pendingInvitations(this.prisma, organizationId),
      this.prisma.auditUsage.groupBy({
        by: ['projectId', 'counted'],
        where: { organizationId, startedAt: month },
        _count: { _all: true },
        _sum: { pages: true, browserSeconds: true },
      }),
      this.prisma.aiCall.aggregate({
        where: { organizationId, createdAt: month },
        _sum: { inputTokens: true, outputTokens: true },
      }),
    ]);
    const totalsOf = (rows: typeof groups): UsageTotals => ({
      audits: rows.reduce((total, row) => total + (row.counted ? row._count._all : 0), 0),
      pages: rows.reduce((total, row) => total + (row._sum.pages ?? 0), 0),
      browserMinutes: minutes(
        rows.reduce((total, row) => total + (row._sum.browserSeconds ?? 0), 0),
      ),
    });
    return {
      plan,
      monthStart: monthStart.toISOString(),
      monthEnd: monthEnd.toISOString(),
      stores: projects.length,
      members,
      pendingInvitations,
      month: totalsOf(groups),
      aiTokens: (ai._sum.inputTokens ?? 0) + (ai._sum.outputTokens ?? 0),
      byStore: projects
        .map((project) => ({
          projectId: project.id,
          name: project.name,
          domain: project.normalizedDomain,
          ...totalsOf(groups.filter((row) => row.projectId === project.id)),
        }))
        .sort((a, b) => b.audits - a.audits || b.pages - a.pages),
    };
  }
}
