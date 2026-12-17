import { Inject, Injectable } from '@nestjs/common';
import type { AiUsage } from '@qa/ai';
import type { AiTask } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { monthStartOf } from '../../common/time/month.js';
import { PlansService } from '../plans/plans.service.js';

/** Who an AI request is for: the workspace pays, the audit (when there is one) has its own cap. */
export interface AiScope {
  organizationId: string;
  projectId?: string | null;
  testRunId?: string | null;
}

/**
 * AI budgets (P12-02, D-063): a workspace's calendar month (its own budget or the platform
 * default, within what its plan allows, D-073) and each audit's cap. A request holds its estimated cost while the provider answers, so
 * parallel jobs can't spend the same remainder; the provider's count replaces it afterwards.
 */
@Injectable()
export class AiBudgetService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly plans: PlansService,
  ) {}

  /** Whether the workspace's plan includes AI at all. */
  async includesAi(organizationId: string): Promise<boolean> {
    return (await this.plans.planOf(organizationId)).aiBudgetUsd !== 0;
  }

  /**
   * Holds `estimateMicroUsd` for one request: the id of its call row, or null when the workspace's
   * month or the audit would go over budget.
   */
  async reserve(
    scope: AiScope,
    task: AiTask,
    model: string,
    estimateMicroUsd: number,
    now = new Date(),
  ): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      // The workspace row stays locked until commit: one reservation at a time per workspace. A lock
      // that lets others name the row: an audit that starts meanwhile holds its store and does so.
      const [org] = await tx.$queryRaw<
        { plan: string | null; aiMonthlyBudgetCents: number | null }[]
      >`
        SELECT plan, ai_monthly_budget_cents AS "aiMonthlyBudgetCents" FROM organizations
        WHERE id = ${scope.organizationId}::uuid FOR NO KEY UPDATE`;
      if (!org) {
        return null;
      }
      const monthBudget = this.plans.aiBudgetMicroUsd(org);
      const month = await tx.aiCall.aggregate({
        _sum: { costMicroUsd: true },
        where: { organizationId: scope.organizationId, createdAt: { gte: monthStartOf(now) } },
      });
      if ((month._sum.costMicroUsd ?? 0) + estimateMicroUsd > monthBudget) {
        return null;
      }
      if (scope.testRunId) {
        const audit = await tx.aiCall.aggregate({
          _sum: { costMicroUsd: true },
          where: { testRunId: scope.testRunId },
        });
        if (
          (audit._sum.costMicroUsd ?? 0) + estimateMicroUsd >
          this.config.ai.auditBudgetMicroUsd
        ) {
          return null;
        }
      }
      const call = await tx.aiCall.create({
        data: {
          organizationId: scope.organizationId,
          projectId: scope.projectId ?? null,
          testRunId: scope.testRunId ?? null,
          task,
          model,
          status: 'RESERVED',
          costMicroUsd: estimateMicroUsd,
          createdAt: now,
        },
        select: { id: true },
      });
      return call.id;
    });
  }

  /** Replaces a reservation with what the provider counted (nothing, when it never answered). */
  async settle(
    callId: string,
    outcome: {
      status: 'SUCCEEDED' | 'FAILED';
      usage: AiUsage | null;
      costMicroUsd: number;
      error?: string;
    },
  ): Promise<void> {
    await this.prisma.aiCall.update({
      where: { id: callId },
      data: {
        status: outcome.status,
        inputTokens: outcome.usage?.inputTokens ?? 0,
        cachedInputTokens: outcome.usage?.cachedInputTokens ?? 0,
        outputTokens: outcome.usage?.outputTokens ?? 0,
        costMicroUsd: outcome.costMicroUsd,
        error: outcome.error ?? null,
      },
    });
  }

  /** An answer served from the cache: counted, free. */
  async recordCached(scope: AiScope, task: AiTask, model: string): Promise<void> {
    await this.prisma.aiCall.create({
      data: {
        organizationId: scope.organizationId,
        projectId: scope.projectId ?? null,
        testRunId: scope.testRunId ?? null,
        task,
        model,
        status: 'CACHED',
        costMicroUsd: 0,
      },
    });
  }
}
