import type { AppConfig } from '../../src/common/config/app-config.js';
import { AiBudgetService } from '../../src/modules/ai/ai-budget.service.js';
import { AuditLogService } from '../../src/modules/audit-logs/audit-log.service.js';
import { PlansService } from '../../src/modules/plans/plans.service.js';
import type { TestApp } from './test-app.js';

/** The AI budgets as the worker builds them, with these settings. */
export function budgetsOf(config: AppConfig, { prisma }: Pick<TestApp, 'prisma'>): AiBudgetService {
  return new AiBudgetService(
    config,
    prisma,
    new PlansService(config, prisma, new AuditLogService(prisma)),
  );
}
