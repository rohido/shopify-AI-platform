import { Injectable } from '@nestjs/common';
import {
  ACTIVE_ISSUE_STATUSES,
  type AiRunSummary,
  type AuditModule,
  aiRunSummarySchema,
  type FindingType,
  QUEUES,
  runJobPayloadSchema,
  type Severity,
} from '@qa/core';
import {
  byImportance,
  findRule,
  isAdvisoryRule,
  type RunDigest,
  runSummaryRequest,
  verifiedRunSummary,
} from '@qa/engine';
import type { Job } from 'bullmq';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { QueueHandler } from '../../worker/queue-handler.js';
import { AiGatewayService } from './ai-gateway.service.js';

/** Enough checks for a clear picture; the request stays small. */
const MAX_CHECKS = 60;
const SEVERITIES: readonly Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
const FINDING_TYPES: readonly FindingType[] = ['DEFECT', 'WARNING', 'RECOMMENDATION', 'INFO'];

type Counts = RunDigest['modules'][number]['findings'];

function countsOf(value: unknown): Counts {
  const record = (typeof value === 'object' && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const count = (key: string) => (typeof record[key] === 'number' ? (record[key] as number) : 0);
  return {
    CRITICAL: count('CRITICAL'),
    HIGH: count('HIGH'),
    MEDIUM: count('MEDIUM'),
    LOW: count('LOW'),
  };
}

const overallOf = (summary: unknown): number | null => {
  const overall = (summary as { scores?: { overall?: unknown } } | null)?.scores?.overall;
  return typeof overall === 'number' ? overall : null;
};

/**
 * Writes the AI summary of a finished audit (P12-03, D-066): a digest of check-level counts goes
 * through the AI gateway (public data only: no store names), and the answer keeps only rule ids
 * the audit has. A summary already written stays (a retried job doesn't pay twice).
 */
@Injectable()
export class RunSummaryHandler implements QueueHandler {
  readonly queue = QUEUES.aiSummary;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: AiGatewayService,
  ) {}

  async handle(job: Job): Promise<void> {
    const { testRunId } = runJobPayloadSchema.parse(job.data);
    const run = await this.prisma.testRun.findUnique({
      where: { id: testRunId },
      select: {
        organizationId: true,
        projectId: true,
        summary: true,
        aiSummary: true,
        startedAt: true,
        completedAt: true,
      },
    });
    const current = aiRunSummarySchema.safeParse(run?.aiSummary);
    if (!run || (current.success && current.data.status === 'READY')) {
      return;
    }
    const digest = await this.digestOf(testRunId, run);
    const at = new Date().toISOString();
    if (digest.checks.length === 0) {
      return this.save(testRunId, {
        status: 'SKIPPED',
        reason: 'NOTHING_TO_SUMMARIZE',
        message: 'This audit has no open findings to summarize.',
        at,
      });
    }
    const outcome = await this.gateway.run(
      'EXECUTIVE_SUMMARY',
      { organizationId: run.organizationId, projectId: run.projectId, testRunId },
      { ...runSummaryRequest(digest), dataClass: 'PUBLIC' },
    );
    switch (outcome.status) {
      case 'DONE':
        return this.save(testRunId, {
          status: 'READY',
          ...verifiedRunSummary(digest, outcome.data),
          model: outcome.model,
          generatedAt: at,
        });
      case 'SKIPPED':
        return this.save(testRunId, {
          status: 'SKIPPED',
          reason: outcome.reason,
          message: outcome.message,
          at,
        });
      case 'FAILED':
        return this.save(testRunId, {
          status: 'FAILED',
          reason: outcome.kind,
          message: outcome.message,
          at,
        });
    }
  }

  private async save(testRunId: string, summary: AiRunSummary): Promise<void> {
    await this.prisma.testRun.update({
      where: { id: testRunId },
      data: { aiSummary: toJsonObject(summary) },
    });
  }

  /** Scores, finding counts and the checks with open findings seen in this audit. */
  private async digestOf(
    testRunId: string,
    run: { projectId: string; summary: unknown; startedAt: Date | null; completedAt: Date | null },
  ): Promise<RunDigest> {
    const [modules, issues, fixed] = await Promise.all([
      this.prisma.moduleSummary.findMany({
        where: { testRunId },
        orderBy: { module: 'asc' },
        select: { module: true, score: true, findingsBySeverity: true },
      }),
      this.prisma.issue.findMany({
        where: {
          projectId: run.projectId,
          lastSeenRunId: testRunId,
          status: { in: [...ACTIVE_ISSUE_STATUSES] },
          findingType: { not: 'INFO' },
        },
        select: {
          ruleId: true,
          module: true,
          severity: true,
          findingType: true,
          firstSeenRunId: true,
        },
      }),
      run.startedAt && run.completedAt
        ? this.prisma.issue.count({
            where: {
              projectId: run.projectId,
              status: { in: ['FIXED', 'VERIFIED'] },
              resolvedAt: { gte: run.startedAt, lte: run.completedAt },
            },
          })
        : 0,
    ]);
    const byRule = new Map<
      string,
      {
        module: AuditModule;
        severity: Severity;
        findingType: FindingType;
        affected: number;
        fresh: number;
      }
    >();
    for (const issue of issues) {
      const entry = byRule.get(issue.ruleId);
      const fresh = issue.firstSeenRunId === testRunId ? 1 : 0;
      if (!entry) {
        byRule.set(issue.ruleId, {
          module: issue.module,
          severity: issue.severity,
          findingType: issue.findingType,
          affected: 1,
          fresh,
        });
        continue;
      }
      entry.affected += 1;
      entry.fresh += fresh;
      // A rule's findings can differ in weight: the most serious one speaks for the check.
      if (SEVERITIES.indexOf(issue.severity) < SEVERITIES.indexOf(entry.severity)) {
        entry.severity = issue.severity;
      }
      if (FINDING_TYPES.indexOf(issue.findingType) < FINDING_TYPES.indexOf(entry.findingType)) {
        entry.findingType = issue.findingType;
      }
    }
    const checks = byImportance(
      [...byRule].map(([ruleId, entry]) => ({
        ruleId,
        title: findRule(ruleId)?.title ?? ruleId,
        module: entry.module,
        severity: entry.severity,
        findingType: entry.findingType,
        advisory: isAdvisoryRule(ruleId),
        affected: entry.affected,
        newInThisAudit: entry.fresh,
      })),
    ).slice(0, MAX_CHECKS);
    return {
      overallScore: overallOf(run.summary),
      modules: modules.map((module) => ({
        module: module.module,
        score: module.score,
        findings: countsOf(module.findingsBySeverity),
      })),
      checks,
      fixedInThisAudit: fixed,
    };
  }
}
