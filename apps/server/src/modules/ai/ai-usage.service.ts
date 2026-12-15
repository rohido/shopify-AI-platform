import { Inject, Injectable } from '@nestjs/common';
import { AI_TASKS, type AiUsageDto, type UpdateAiBudgetInput } from '@qa/core';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { monthStartOf } from '../../common/time/month.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { PlansService, planLimit } from '../plans/plans.service.js';
import { microUsdToUsd } from './ai-costs.js';

const CENTS_PER_USD = 100;

/** A workspace's AI spend this month and its budget (P12-02). */
@Injectable()
export class AiUsageService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly plans: PlansService,
  ) {}

  async usage(organizationId: string, now = new Date()): Promise<AiUsageDto> {
    const monthStart = monthStartOf(now);
    const [org, groups] = await Promise.all([
      this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { aiMonthlyBudgetCents: true, plan: true },
      }),
      this.prisma.aiCall.groupBy({
        by: ['task', 'status'],
        where: { organizationId, createdAt: { gte: monthStart } },
        _count: { _all: true },
        _sum: {
          costMicroUsd: true,
          inputTokens: true,
          cachedInputTokens: true,
          outputTokens: true,
        },
      }),
    ]);
    if (!org) {
      throw AppError.notFound('Organization');
    }
    const sum = (pick: (group: (typeof groups)[number]) => number) =>
      groups.reduce((total, group) => total + pick(group), 0);
    const count = (group: (typeof groups)[number]) => group._count._all;
    const spent = (group: (typeof groups)[number]) => group._sum.costMicroUsd ?? 0;
    const custom = org.aiMonthlyBudgetCents;
    const planBudgetUsd = this.plans.byId(org.plan).aiBudgetUsd;
    return {
      enabled: this.config.ai.apiKey !== null && planBudgetUsd !== 0,
      includedInPlan: planBudgetUsd !== 0,
      monthStart: monthStart.toISOString(),
      spentUsd: microUsdToUsd(sum(spent)),
      budgetUsd: microUsdToUsd(this.plans.aiBudgetMicroUsd(org)),
      customBudgetUsd: custom === null ? null : custom / CENTS_PER_USD,
      planBudgetUsd,
      calls: sum((group) => (group.status === 'CACHED' ? 0 : count(group))),
      cachedCalls: sum((group) => (group.status === 'CACHED' ? count(group) : 0)),
      failedCalls: sum((group) => (group.status === 'FAILED' ? count(group) : 0)),
      inputTokens: sum((group) => group._sum.inputTokens ?? 0),
      cachedInputTokens: sum((group) => group._sum.cachedInputTokens ?? 0),
      outputTokens: sum((group) => group._sum.outputTokens ?? 0),
      byTask: AI_TASKS.flatMap((task) => {
        const ofTask = groups.filter((group) => group.task === task);
        if (ofTask.length === 0) {
          return [];
        }
        const total = (pick: (group: (typeof groups)[number]) => number) =>
          ofTask.reduce((acc, group) => acc + pick(group), 0);
        return [
          {
            task,
            model: this.config.ai.models[task],
            calls: total((group) => (group.status === 'CACHED' ? 0 : count(group))),
            cachedCalls: total((group) => (group.status === 'CACHED' ? count(group) : 0)),
            spentUsd: microUsdToUsd(total(spent)),
          },
        ];
      }),
      privateDataAllowed: this.config.ai.privateDataAllowed,
    };
  }

  async updateBudget(
    organizationId: string,
    actorUserId: string,
    input: UpdateAiBudgetInput,
  ): Promise<AiUsageDto> {
    const plan = await this.plans.planOf(organizationId);
    if (
      input.monthlyBudgetUsd !== null &&
      plan.aiBudgetUsd !== null &&
      input.monthlyBudgetUsd > plan.aiBudgetUsd
    ) {
      throw planLimit(
        plan.aiBudgetUsd === 0
          ? `Your ${plan.name} plan doesn’t include AI.`
          : `Your ${plan.name} plan covers up to $${plan.aiBudgetUsd} of AI a month.`,
      );
    }
    const cents =
      input.monthlyBudgetUsd === null ? null : Math.round(input.monthlyBudgetUsd * CENTS_PER_USD);
    await this.prisma.organization.update({
      where: { id: organizationId },
      data: { aiMonthlyBudgetCents: cents },
    });
    await this.auditLog.record({
      action: 'ai.budget_changed',
      organizationId,
      actorUserId,
      resourceType: 'organization',
      resourceId: organizationId,
      metadata: { monthlyBudgetUsd: input.monthlyBudgetUsd },
    });
    return this.usage(organizationId);
  }
}
