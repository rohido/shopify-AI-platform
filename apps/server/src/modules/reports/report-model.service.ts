import { Injectable } from '@nestjs/common';
import {
  AUDIT_MODULES,
  type AuditModule,
  type FindingType,
  type ModuleFacts,
  moduleFactsSchema,
  type ReportScope,
  runSummarySchema,
  SEVERITIES,
  type Severity,
  type SeverityCounts,
} from '@qa/core';
import {
  emptySeverityCounts,
  isAdvisoryRule,
  overallScore,
  ruleCatalog,
  SEVERITY_WEIGHT,
} from '@qa/engine';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { ComparisonService } from '../history/comparison.service.js';

export interface ReportFinding {
  ruleId: string;
  title: string;
  module: AuditModule;
  severity: Severity;
  findingType: FindingType;
  /** Suggested by an AI review (P12-04): listed after what the checks found, and labelled. */
  advisory: boolean;
  detail: string | null;
  pageUrl: string | null;
  recommendation: string;
}

export interface ReportRecommendation {
  ruleId: string;
  title: string;
  module: AuditModule;
  severity: Severity;
  advisory: boolean;
  affected: number;
  recommendation: string;
}

export interface ReportModuleSummary {
  module: AuditModule;
  selected: boolean;
  score: number | null;
  totalChecks: number;
  failedChecks: number;
  bySeverity: SeverityCounts;
  topFindings: ReportFinding[];
}

export interface ReportIssueGroup {
  ruleId: string;
  title: string;
  severity: Severity;
  findingType: FindingType;
  advisory: boolean;
  description: string;
  recommendation: string;
  count: number;
  /** Up to 25 affected records/pages. */
  entities: { label: string; detail: string | null }[];
}

export interface ReportModel {
  scope: ReportScope;
  generatedAt: string;
  project: { name: string; websiteUrl: string; platform: string };
  run: {
    id: string;
    createdAt: string;
    completedAt: string | null;
    status: string;
    storeSnapshotAt: string | null;
  };
  overall: number | null;
  bySeverity: SeverityCounts;
  modules: ReportModuleSummary[];
  /** Critical and high findings, most severe first (up to 15). */
  critical: ReportFinding[];
  /**
   * Rules ranked by impact = Σ severity weight × confidence over affected records (up to 10); AI
   * advice only after everything the checks found.
   */
  recommendations: ReportRecommendation[];
  comparison: {
    previousDate: string;
    previousOverall: number | null;
    new: number;
    fixed: number;
    reopened: number;
  } | null;
  /** Module scope only. */
  detail: {
    module: AuditModule;
    checks: {
      title: string;
      area: string;
      status: string;
      advisory: boolean;
      applicable: number;
      failed: number;
    }[];
    groups: ReportIssueGroup[];
    facts: ModuleFacts[];
  } | null;
}

const RANK = new Map(SEVERITIES.map((severity, index) => [severity, index]));
const CATALOG = new Map(ruleCatalog().map((rule) => [rule.id, rule]));
const adviceLast = (a: { ruleId: string }, b: { ruleId: string }) =>
  Number(isAdvisoryRule(a.ruleId)) - Number(isAdvisoryRule(b.ruleId));
const bySeverity = <T extends { ruleId: string; severity: Severity }>(a: T, b: T) =>
  adviceLast(a, b) || (RANK.get(a.severity) ?? 9) - (RANK.get(b.severity) ?? 9);

/**
 * Assembles what a report shows (P6-02) from an audit: scores, findings, ranked recommendations,
 * the comparison with the previous audit, and — for a module report — every issue group.
 */
@Injectable()
export class ReportModelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly comparisons: ComparisonService,
  ) {}

  async build(organizationId: string, testRunId: string, scope: ReportScope): Promise<ReportModel> {
    const run = await this.prisma.testRun.findFirst({
      where: { id: testRunId, organizationId, project: { deletedAt: null } },
      select: {
        id: true,
        projectId: true,
        status: true,
        modules: true,
        summary: true,
        createdAt: true,
        completedAt: true,
        project: { select: { name: true, websiteUrl: true, platform: true } },
        summaries: true,
        jobs: { select: { module: true, result: true } },
      },
    });
    if (!run) {
      throw AppError.notFound('Audit');
    }
    const issues = await this.prisma.issue.findMany({
      where: {
        projectId: run.projectId,
        findingType: { not: 'INFO' },
        status: { not: 'IGNORED' },
        occurrences: { some: { testRunId } },
      },
      select: {
        ruleId: true,
        title: true,
        module: true,
        severity: true,
        findingType: true,
        detail: true,
        pageUrl: true,
        entityKey: true,
        confidence: true,
        description: true,
        recommendation: true,
      },
    });
    const findings = issues.map(
      (issue): ReportFinding => ({
        ruleId: issue.ruleId,
        title: issue.title,
        module: issue.module,
        severity: issue.severity,
        findingType: issue.findingType,
        advisory: isAdvisoryRule(issue.ruleId),
        detail: issue.detail,
        pageUrl: issue.pageUrl,
        recommendation: issue.recommendation,
      }),
    );
    const counts = emptySeverityCounts();
    for (const finding of findings) {
      counts[finding.severity] += 1;
    }

    const impact = new Map<string, ReportRecommendation & { weight: number }>();
    for (const issue of issues) {
      const entry = impact.get(issue.ruleId) ?? {
        ruleId: issue.ruleId,
        title: CATALOG.get(issue.ruleId)?.title ?? issue.title,
        module: issue.module,
        severity: issue.severity,
        advisory: isAdvisoryRule(issue.ruleId),
        affected: 0,
        recommendation: issue.recommendation,
        weight: 0,
      };
      entry.affected += 1;
      entry.weight += SEVERITY_WEIGHT[issue.severity] * issue.confidence;
      if ((RANK.get(issue.severity) ?? 9) < (RANK.get(entry.severity) ?? 9)) {
        entry.severity = issue.severity;
      }
      impact.set(issue.ruleId, entry);
    }

    const comparison = await this.comparisons.compare(organizationId, testRunId).catch(() => null);
    const summary = runSummarySchema.safeParse(run.summary);
    const modules = AUDIT_MODULES.map((module): ReportModuleSummary => {
      const row = run.summaries.find((item) => item.module === module);
      const own = findings.filter((finding) => finding.module === module);
      const moduleCounts = emptySeverityCounts();
      for (const finding of own) {
        moduleCounts[finding.severity] += 1;
      }
      return {
        module,
        selected: run.modules.includes(module),
        score: row?.score ?? null,
        totalChecks: row?.totalChecks ?? 0,
        failedChecks: row?.failedChecks ?? 0,
        bySeverity: moduleCounts,
        topFindings: own.sort(bySeverity).slice(0, 3),
      };
    });

    return {
      scope,
      generatedAt: new Date().toISOString(),
      project: {
        name: run.project.name,
        websiteUrl: run.project.websiteUrl,
        platform: run.project.platform,
      },
      run: {
        id: run.id,
        createdAt: run.createdAt.toISOString(),
        completedAt: run.completedAt?.toISOString() ?? null,
        status: run.status,
        storeSnapshotAt: summary.success ? (summary.data.storeSnapshotAt ?? null) : null,
      },
      overall: overallScore(run.summaries.map((row) => row.score)),
      bySeverity: counts,
      modules,
      critical: findings
        .filter((finding) => finding.severity === 'CRITICAL' || finding.severity === 'HIGH')
        .sort(bySeverity)
        .slice(0, 15),
      recommendations: [...impact.values()]
        .sort((a, b) => adviceLast(a, b) || b.weight - a.weight)
        .slice(0, 10)
        .map(({ weight: _weight, ...rest }) => rest),
      comparison: comparison?.previous
        ? {
            previousDate: comparison.previous.createdAt,
            previousOverall: comparison.previous.overallScore,
            new: comparison.issues.new,
            fixed: comparison.issues.fixed,
            reopened: comparison.issues.reopened,
          }
        : null,
      detail: scope === 'EXECUTIVE' ? null : await this.detail(run, scope, issues),
    };
  }

  private async detail(
    run: { id: string; jobs: { module: AuditModule | null; result: unknown }[] },
    module: AuditModule,
    issues: {
      ruleId: string;
      module: AuditModule;
      severity: Severity;
      findingType: FindingType;
      title: string;
      detail: string | null;
      pageUrl: string | null;
      entityKey: string;
      description: string;
      recommendation: string;
    }[],
  ): Promise<ReportModel['detail']> {
    const executions = await this.prisma.ruleExecution.findMany({
      where: { testRunId: run.id, module },
      orderBy: { ruleId: 'asc' },
    });
    const groups = new Map<string, ReportIssueGroup>();
    for (const issue of issues.filter((item) => item.module === module).sort(bySeverity)) {
      const meta = CATALOG.get(issue.ruleId);
      const group = groups.get(issue.ruleId) ?? {
        ruleId: issue.ruleId,
        title: meta?.title ?? issue.title,
        severity: issue.severity,
        findingType: issue.findingType,
        advisory: isAdvisoryRule(issue.ruleId),
        description: issue.description,
        recommendation: issue.recommendation,
        count: 0,
        entities: [],
      };
      group.count += 1;
      if (group.entities.length < 25) {
        group.entities.push({
          label: issue.pageUrl ?? (issue.title.split(' — ')[1] || issue.entityKey),
          detail: issue.detail,
        });
      }
      groups.set(issue.ruleId, group);
    }
    return {
      module,
      checks: executions.map((execution) => ({
        title: CATALOG.get(execution.ruleId)?.title ?? execution.ruleId,
        area: execution.ruleId.split('.')[1] ?? 'general',
        status:
          execution.status === 'EXECUTED'
            ? execution.failed > 0
              ? 'FAILING'
              : 'PASSING'
            : execution.status,
        advisory: isAdvisoryRule(execution.ruleId),
        applicable: execution.applicable,
        failed: execution.failed,
      })),
      groups: [...groups.values()].sort((a, b) => bySeverity(a, b) || b.count - a.count),
      facts: run.jobs
        .filter((job) => job.module === module)
        .flatMap((job) => {
          const facts = moduleFactsSchema.safeParse(
            (job.result as { facts?: unknown } | null)?.facts,
          );
          return facts.success ? [facts.data] : [];
        }),
    };
  }
}
