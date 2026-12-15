import { Injectable } from '@nestjs/common';
import {
  AUDIT_MODULES,
  type AuditModule,
  MODULE_JOBS,
  type ModuleCardDto,
  type ModuleResultsDto,
  type ModuleSummaryDto,
  moduleFactsSchema,
  type RuleExecutionDto,
  type RunResultsDto,
  type ScoresDto,
  SEVERITIES,
  type SeverityCounts,
} from '@qa/core';
import { emptySeverityCounts, overallScore, ruleCatalog } from '@qa/engine';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

const summarySelect = {
  module: true,
  score: true,
  totalChecks: true,
  passedChecks: true,
  failedChecks: true,
  findingsBySeverity: true,
} as const satisfies Prisma.ModuleSummarySelect;

const jobSelect = {
  jobType: true,
  module: true,
  status: true,
  errorMessage: true,
  result: true,
} as const satisfies Prisma.TestJobSelect;

type SummaryRow = Prisma.ModuleSummaryGetPayload<{ select: typeof summarySelect }>;
type JobRow = Prisma.TestJobGetPayload<{ select: typeof jobSelect }>;

const CATALOG = new Map(ruleCatalog().map((rule) => [rule.id, rule]));
const SEVERITY_RANK = new Map(SEVERITIES.map((severity, index) => [severity, index]));

function severityCounts(value: unknown): SeverityCounts {
  const counts = emptySeverityCounts();
  if (typeof value === 'object' && value !== null) {
    for (const severity of SEVERITIES) {
      const count = (value as Record<string, unknown>)[severity];
      counts[severity] = typeof count === 'number' ? count : 0;
    }
  }
  return counts;
}

function toSummaryDto(row: SummaryRow): ModuleSummaryDto {
  return {
    module: row.module,
    score: row.score,
    totalChecks: row.totalChecks,
    passedChecks: row.passedChecks,
    failedChecks: row.failedChecks,
    findingsBySeverity: severityCounts(row.findingsBySeverity),
  };
}

const resultField = (job: JobRow, field: string): unknown =>
  typeof job.result === 'object' && job.result !== null && !Array.isArray(job.result)
    ? (job.result as Record<string, unknown>)[field]
    : undefined;

function jobMessage(job: JobRow): string | null {
  if (job.errorMessage) {
    return job.errorMessage;
  }
  const message = (job.result as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : null;
}

/** A module's state in a run: selected? scored? still running? failed or skipped (and why)? */
function moduleCard(
  module: AuditModule,
  selected: readonly AuditModule[],
  summaries: readonly SummaryRow[],
  jobs: readonly JobRow[],
): ModuleCardDto {
  const base = { module, summary: null, message: null };
  if (!selected.includes(module)) {
    return { ...base, state: 'NOT_RUN' };
  }
  const row = summaries.find((candidate) => candidate.module === module);
  const summary = row ? toSummaryDto(row) : null;
  const own = jobs.filter((job) => job.module === module);
  const first = (status: JobRow['status']) => own.find((job) => job.status === status);
  // Multi-job modules (CONTENT) score progressively: running until every job reported.
  if (first('RUNNING') || (summary && first('PENDING'))) {
    return { ...base, state: 'RUNNING', summary };
  }
  if (summary) {
    return { ...base, state: 'SCORED', summary };
  }
  const failed = first('FAILED');
  if (first('PENDING') || own.length === 0) {
    return { ...base, state: 'PENDING' };
  }
  if (failed) {
    return { ...base, state: 'FAILED', message: jobMessage(failed) };
  }
  const cancelled = first('CANCELLED');
  if (cancelled) {
    return { ...base, state: 'CANCELLED', message: jobMessage(cancelled) };
  }
  const skipped = first('SKIPPED');
  return { ...base, state: 'SKIPPED', message: skipped ? jobMessage(skipped) : null };
}

/** Run results, module check lists and project scores (PRD §15.3 results endpoints). */
@Injectable()
export class ResultsService {
  constructor(private readonly prisma: PrismaService) {}

  async runResults(organizationId: string, testRunId: string): Promise<RunResultsDto> {
    const run = await this.findRun(organizationId, testRunId);
    const [bySeverity, created, resolved] = await Promise.all([
      this.prisma.issueOccurrence.groupBy({
        by: ['severity'],
        where: { testRunId, issue: { findingType: { not: 'INFO' } } },
        _count: { _all: true },
      }),
      this.prisma.issue.count({
        where: {
          projectId: run.projectId,
          firstSeenRunId: testRunId,
          findingType: { not: 'INFO' },
        },
      }),
      this.prisma.issueHistory.count({ where: { testRunId, reason: 'AUTO_RESOLVED' } }),
    ]);
    const counts = emptySeverityCounts();
    for (const row of bySeverity) {
      counts[row.severity] = row._count._all;
    }
    return {
      testRunId,
      projectId: run.projectId,
      status: run.status,
      overallScore: overallScore(run.summaries.map((summary) => summary.score)),
      modules: AUDIT_MODULES.map((module) =>
        moduleCard(module, run.modules, run.summaries, run.jobs),
      ),
      issues: {
        detected: Object.values(counts).reduce((sum, count) => sum + count, 0),
        new: created,
        resolved,
        bySeverity: counts,
      },
    };
  }

  async moduleResults(
    organizationId: string,
    testRunId: string,
    module: AuditModule,
  ): Promise<ModuleResultsDto> {
    const run = await this.findRun(organizationId, testRunId);
    const [executions, findingCounts] = await Promise.all([
      this.prisma.ruleExecution.findMany({ where: { testRunId, module } }),
      this.prisma.issue.groupBy({
        by: ['ruleId'],
        where: { projectId: run.projectId, module, occurrences: { some: { testRunId } } },
        _count: { _all: true },
      }),
    ]);
    const findingsByRule = new Map(findingCounts.map((row) => [row.ruleId, row._count._all]));
    const moduleJobs = MODULE_JOBS[module].flatMap((spec) => {
      const job = run.jobs.find((candidate) => candidate.jobType === spec.jobType);
      return job ? [job] : [];
    });
    return {
      testRunId,
      projectId: run.projectId,
      module,
      card: moduleCard(module, run.modules, run.summaries, run.jobs),
      executions: executions
        .map((execution): RuleExecutionDto => {
          const meta = CATALOG.get(execution.ruleId);
          return {
            ruleId: execution.ruleId,
            area: execution.ruleId.split('.')[1] ?? 'general',
            title: meta?.title ?? execution.ruleId,
            description: meta?.description ?? '',
            recommendation: meta?.recommendation ?? '',
            module: execution.module,
            scope: meta?.scope ?? 'SITE',
            severity: meta?.severity ?? 'LOW',
            findingType: meta?.findingType ?? 'WARNING',
            advisory: meta?.advisory ?? false,
            status: execution.status,
            applicable: execution.applicable,
            failed: execution.failed,
            findings: findingsByRule.get(execution.ruleId) ?? 0,
            error: execution.error,
          };
        })
        .sort(byAttention),
      facts: moduleJobs.flatMap((job) => {
        const facts = moduleFactsSchema.safeParse(resultField(job, 'facts'));
        return facts.success ? [facts.data] : [];
      }),
      jobs: moduleJobs.map((job) => {
        const score = resultField(job, 'score');
        return {
          jobType: job.jobType,
          status: job.status,
          score: typeof score === 'number' ? score : null,
          message: jobMessage(job),
        };
      }),
    };
  }

  /** Health scores of the project's latest finished, scored audit. */
  async latestScores(projectId: string): Promise<ScoresDto> {
    const run = await this.prisma.testRun.findFirst({
      where: { projectId, status: { in: ['COMPLETED', 'PARTIAL'] }, summaries: { some: {} } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, summaries: { select: { module: true, score: true } } },
    });
    if (!run) {
      return { overall: null, modules: {}, testRunId: null };
    }
    return {
      overall: overallScore(run.summaries.map((summary) => summary.score)),
      modules: Object.fromEntries(run.summaries.map((summary) => [summary.module, summary.score])),
      testRunId: run.id,
    };
  }

  private async findRun(organizationId: string, testRunId: string) {
    const run = await this.prisma.testRun.findFirst({
      where: { id: testRunId, organizationId },
      select: {
        projectId: true,
        status: true,
        modules: true,
        summaries: { select: summarySelect },
        jobs: { select: jobSelect },
      },
    });
    if (!run) {
      throw AppError.notFound('Audit');
    }
    return run;
  }
}

/** Errored checks first, then failing ones by severity, then passing, then not applicable. */
function byAttention(a: RuleExecutionDto, b: RuleExecutionDto): number {
  const group = (execution: RuleExecutionDto): number => {
    if (execution.status === 'ERRORED') {
      return 0;
    }
    if (execution.status === 'NOT_APPLICABLE') {
      return 3;
    }
    return execution.failed > 0 ? 1 : 2;
  };
  return (
    group(a) - group(b) ||
    (SEVERITY_RANK.get(a.severity) ?? 0) - (SEVERITY_RANK.get(b.severity) ?? 0) ||
    a.ruleId.localeCompare(b.ruleId)
  );
}
