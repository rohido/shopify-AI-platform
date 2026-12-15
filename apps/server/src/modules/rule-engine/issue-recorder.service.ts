import { Injectable } from '@nestjs/common';
import type { AuditModule, IssueStatus } from '@qa/core';
import {
  ADVISORY_RULE_IDS,
  emptySeverityCounts,
  executionWeight,
  isAdvisoryRule,
  issueFingerprint,
  type RuleExecution,
  type RuleFinding,
  type RuleRunResult,
  scoreExecutions,
} from '@qa/engine';
import { toJsonObject, toJsonValue } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

export interface RecordContext {
  organizationId: string;
  projectId: string;
  testRunId: string;
  module: AuditModule;
  /** The job's rule pack: its executions are replaced, other jobs' of the module are kept. */
  ruleIds: readonly string[];
  /**
   * The input covered everything (complete crawl, full store snapshot), so "not seen any more"
   * is meaningful even for entities that weren't re-checked.
   */
  complete: boolean;
}

export interface RecordOutcome {
  created: number;
  redetected: number;
  reopened: number;
  resolved: number;
}

interface Detection extends RuleFinding {
  fingerprint: string;
}

/** Statuses an undetected issue can move out of when the run proves it fixed. */
const RESOLVABLE: IssueStatus[] = ['OPEN', 'IN_PROGRESS', 'REOPENED', 'FIXED'];
const TRANSACTION_TIMEOUT_MS = 60_000;

/**
 * Persists one module's rule results for a run (PRD §12.5): issues are de-duplicated by
 * fingerprint, each run adds an occurrence with its own evidence, fixed issues that come back are
 * reopened, and active issues are auto-verified only when the rule re-checked their entity (or
 * the crawl was complete). Idempotent per run, so a retried job never double-counts.
 */
@Injectable()
export class IssueRecorder {
  constructor(private readonly prisma: PrismaService) {}

  record(ctx: RecordContext, result: RuleRunResult): Promise<RecordOutcome> {
    const detections = uniqueDetections(ctx.projectId, result.findings);
    return this.prisma.$transaction(
      async (tx) => {
        // Jobs of one run record one at a time, so module summaries see every committed job.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.testRunId}, 0))`;
        await this.saveExecutions(tx, ctx, result.executions);
        const now = new Date();
        const existing = await tx.issue.findMany({
          where: {
            projectId: ctx.projectId,
            fingerprint: { in: detections.map((d) => d.fingerprint) },
          },
          select: {
            id: true,
            fingerprint: true,
            status: true,
            lastSeenRunId: true,
            severity: true,
            findingType: true,
            title: true,
            detail: true,
            pageUrl: true,
            confidence: true,
            description: true,
            recommendation: true,
          },
        });
        const byFingerprint = new Map(existing.map((issue) => [issue.fingerprint, issue]));
        const fresh = detections.filter((d) => !byFingerprint.has(d.fingerprint));
        const created = await tx.issue.createManyAndReturn({
          data: fresh.map((d) => ({
            organizationId: ctx.organizationId,
            projectId: ctx.projectId,
            fingerprint: d.fingerprint,
            ruleId: d.rule.id,
            module: d.rule.module,
            category: d.rule.category,
            entityType: d.rule.scope,
            entityKey: d.finding.entityKey,
            firstSeenRunId: ctx.testRunId,
            lastSeenRunId: ctx.testRunId,
            firstDetectedAt: now,
            lastDetectedAt: now,
            ...issueContent(d),
          })),
          select: { id: true, fingerprint: true },
          skipDuplicates: true,
        });
        const ids = new Map<string, string>([
          ...existing.map((issue): [string, string] => [issue.fingerprint, issue.id]),
          ...created.map((issue): [string, string] => [issue.fingerprint, issue.id]),
        ]);

        // Seen again in a new run: bump counters once (re-processing the same run is a no-op).
        const seenBefore = existing.filter((issue) => issue.lastSeenRunId !== ctx.testRunId);
        await tx.issue.updateMany({
          where: {
            id: { in: seenBefore.map((issue) => issue.id) },
            lastSeenRunId: { not: ctx.testRunId },
          },
          data: {
            lastSeenRunId: ctx.testRunId,
            lastDetectedAt: now,
            occurrenceCount: { increment: 1 },
          },
        });
        // Rule wording, severity overrides and details evolve; keep issues showing the latest.
        const detectionByFingerprint = new Map(detections.map((d) => [d.fingerprint, d]));
        for (const issue of existing) {
          const detection = detectionByFingerprint.get(issue.fingerprint);
          const content = detection ? issueContent(detection) : null;
          if (content && hasChanged(issue, content)) {
            await tx.issue.update({ where: { id: issue.id }, data: content });
          }
        }
        const reopened = existing.filter(
          (issue) => issue.status === 'FIXED' || issue.status === 'VERIFIED',
        );
        await this.transition(tx, ctx, reopened, 'REOPENED', 'AUTO_REOPENED', now);

        await tx.issueOccurrence.createMany({
          data: detections.flatMap((d) => {
            const issueId = ids.get(d.fingerprint);
            return issueId
              ? [
                  {
                    issueId,
                    testRunId: ctx.testRunId,
                    severity: d.severity,
                    detail: d.finding.detail ?? null,
                    evidence: toJsonValue(d.finding.evidence),
                    detectedAt: now,
                  },
                ]
              : [];
          }),
          skipDuplicates: true,
        });
        await tx.issueHistory.createMany({
          data: created.map((issue) => ({
            issueId: issue.id,
            fromStatus: null,
            toStatus: 'OPEN' as const,
            reason: 'DETECTED' as const,
            testRunId: ctx.testRunId,
            createdAt: now,
          })),
        });
        const resolved = await this.resolveUndetected(tx, ctx, result.executions, now);
        await this.saveModuleSummary(tx, ctx);
        return {
          created: created.length,
          redetected: seenBefore.length,
          reopened: reopened.length,
          resolved,
        };
      },
      { timeout: TRANSACTION_TIMEOUT_MS },
    );
  }

  /** This job's rule executions are replaced as a whole (retries overwrite). */
  private async saveExecutions(
    tx: Prisma.TransactionClient,
    ctx: RecordContext,
    executions: readonly RuleExecution[],
  ): Promise<void> {
    await tx.ruleExecution.deleteMany({
      where: { testRunId: ctx.testRunId, module: ctx.module, ruleId: { in: [...ctx.ruleIds] } },
    });
    await tx.ruleExecution.createMany({
      data: executions.map((execution) => ({
        testRunId: ctx.testRunId,
        ruleId: execution.rule.id,
        module: ctx.module,
        status: execution.status,
        applicable: execution.applicable,
        failed: execution.failed,
        error: execution.error,
        durationMs: execution.durationMs,
        scoreWeight: executionWeight(execution.rule),
      })),
    });
  }

  /**
   * The module summary is rebuilt from every job of the module recorded so far (CONTENT has
   * several), so it is always the aggregate — never the last job's partial view. AI advice isn't
   * part of it: the same audit has the same summary with AI or without (P12-04).
   */
  private async saveModuleSummary(tx: Prisma.TransactionClient, ctx: RecordContext): Promise<void> {
    const [executions, bySeverity] = await Promise.all([
      tx.ruleExecution.findMany({
        where: { testRunId: ctx.testRunId, module: ctx.module },
        select: {
          ruleId: true,
          status: true,
          applicable: true,
          failed: true,
          scoreWeight: true,
        },
      }),
      tx.issueOccurrence.groupBy({
        by: ['severity'],
        where: {
          testRunId: ctx.testRunId,
          issue: { module: ctx.module, ruleId: { notIn: [...ADVISORY_RULE_IDS] } },
        },
        _count: { _all: true },
      }),
    ]);
    const findingsBySeverity = emptySeverityCounts();
    for (const row of bySeverity) {
      findingsBySeverity[row.severity] = row._count._all;
    }
    const score = scoreExecutions(
      executions.map((execution) => ({
        ...execution,
        weight: execution.scoreWeight,
        advisory: isAdvisoryRule(execution.ruleId),
      })),
      findingsBySeverity,
    );
    const summary = {
      score: score.score,
      totalChecks: score.totalChecks,
      passedChecks: score.passedChecks,
      failedChecks: score.failedChecks,
      findingsBySeverity: toJsonObject(score.findingsBySeverity),
    };
    await tx.moduleSummary.upsert({
      where: { testRunId_module: { testRunId: ctx.testRunId, module: ctx.module } },
      create: { testRunId: ctx.testRunId, module: ctx.module, ...summary },
      update: summary,
    });
  }

  /**
   * Active (or user-fixed) issues this run didn't detect become VERIFIED when their rule ran
   * cleanly and either re-checked the entity or covered everything (complete crawl / snapshot,
   * and the rule saw all it judges — not, say, scripts a lower scan level didn't read). Errored or
   * disabled rules and entities outside a partial crawl keep their status.
   */
  private async resolveUndetected(
    tx: Prisma.TransactionClient,
    ctx: RecordContext,
    executions: readonly RuleExecution[],
    now: Date,
  ): Promise<number> {
    const clean = new Map(
      executions
        .filter((execution) => execution.status !== 'ERRORED')
        .map((execution) => [execution.rule.id, execution]),
    );
    const candidates = await tx.issue.findMany({
      where: {
        projectId: ctx.projectId,
        module: ctx.module,
        ruleId: { in: [...clean.keys()] },
        status: { in: RESOLVABLE },
        lastSeenRunId: { not: ctx.testRunId },
      },
      select: { id: true, ruleId: true, entityKey: true, status: true },
    });
    const resolvable = candidates.filter((issue) => {
      const execution = clean.get(issue.ruleId);
      return (
        (ctx.complete && execution?.partial === false) ||
        execution?.checked.has(issue.entityKey) === true
      );
    });
    await this.transition(tx, ctx, resolvable, 'VERIFIED', 'AUTO_RESOLVED', now);
    return resolvable.length;
  }

  private async transition(
    tx: Prisma.TransactionClient,
    ctx: RecordContext,
    issues: readonly { id: string; status: IssueStatus }[],
    toStatus: IssueStatus,
    reason: 'AUTO_REOPENED' | 'AUTO_RESOLVED',
    now: Date,
  ): Promise<void> {
    if (issues.length === 0) {
      return;
    }
    await tx.issue.updateMany({
      where: { id: { in: issues.map((issue) => issue.id) } },
      data: { status: toStatus, resolvedAt: toStatus === 'VERIFIED' ? now : null },
    });
    await tx.issueHistory.createMany({
      data: issues.map((issue) => ({
        issueId: issue.id,
        fromStatus: issue.status,
        toStatus,
        reason,
        testRunId: ctx.testRunId,
        createdAt: now,
      })),
    });
  }
}

/** One detection per fingerprint (a rule reporting the same entity twice keeps the first). */
function uniqueDetections(projectId: string, findings: readonly RuleFinding[]): Detection[] {
  const seen = new Map<string, Detection>();
  for (const item of findings) {
    const fingerprint = issueFingerprint(
      projectId,
      item.rule.id,
      item.finding.entityKey,
      item.finding.discriminator,
    );
    if (!seen.has(fingerprint)) {
      seen.set(fingerprint, { ...item, fingerprint });
    }
  }
  return [...seen.values()];
}

/** Fields refreshed from the latest detection. */
function issueContent(detection: Detection) {
  const { rule, finding } = detection;
  return {
    severity: detection.severity,
    findingType: finding.findingType ?? rule.findingType,
    title: (finding.title ?? rule.title).slice(0, 500),
    detail: finding.detail?.slice(0, 1000) ?? null,
    description: rule.description,
    recommendation: rule.recommendation,
    pageUrl: finding.pageUrl ?? null,
    confidence: detection.confidence,
  };
}

function hasChanged(
  current: Record<string, unknown>,
  next: ReturnType<typeof issueContent>,
): boolean {
  return (Object.keys(next) as (keyof typeof next)[]).some((key) => current[key] !== next[key]);
}
